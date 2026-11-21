import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations, settleTerminalTicket } from "../primitives/durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { StartupArmDraft } from "../../../../../contracts/src/startup-lifecycle-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { DeviceEvidence, Registered } from "../../../ports/device.js";
import { StartupInspectionError } from "../../actions/startup-inspection-context.js";
import type { StartupInspectionInput } from "../../actions/startup-inspection-context.js";
import { startupArmCommit } from "./startup-arm-commit.js";
import { StartupArmExecutionCode as Code, StartupArmExecutionStatus as Status } from "./startup-arm-execution.js";
import type { StartupArmBlockedCode, StartupArmExecutionRequest, StartupArmExecutionResult, StartupArmExecutorOptions } from "./startup-arm-execution.js";
import { StartupArmError, StartupArmReservation } from "./startup-arm-transition.js";

type Failure = Exclude<StartupArmExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution = Readonly<{ request: StartupArmExecutionRequest; transaction: StartupArmReservation; draft: StartupArmDraft; epoch: number; generation: string }>;
type Saved = Extract<Awaited<ReturnType<StartupArmExecutorOptions["recorder"]["recordObservation"]>>, { status: SavedObservationStatus.Saved }>;
const validId = createValidator(Uuid);
class ArmGenerationChanged extends Error {}
function errorCode(error: unknown) { return error instanceof StartupArmError || error instanceof StartupInspectionError ? error.code : null; }
export class StartupArmExecutor {
  private readonly options: StartupArmExecutorOptions;
  private active = false;
  private blocked: StartupArmBlockedCode | null = null;
  constructor(options: StartupArmExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: StartupArmExecutionRequest): Promise<StartupArmExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    catch (error) { return this.block(errorCode(error) ?? Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private current(request: StartupArmExecutionRequest): StartupInspectionInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now() } : null;
  }
  private matches(input: StartupInspectionInput, request: StartupArmExecutionRequest): boolean {
    const value = input.task.value;
    return value.task_version === request.expected_task_version && value.action_index === request.identity.action_index
      && request.identity.action_index === 0 && value.action_ids[0] === request.identity.action_id;
  }
  private prepare(request: StartupArmExecutionRequest): PreparedExecution | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const current = this.current(request);
    if (!current || !this.matches(current, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = current.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid) || request.reserve_commit_id === request.settle_commit_id) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = StartupArmReservation.create({ ...current, preparation: !!request.preparation, parent_node_id: request.identity.node_id,
        arm_node_id: request.arm_node_id, execution_identity: request.execution_identity });
      const { communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = request.correlation;
      const draft = startupArmCommit(reservation.reservation, { commit_id: request.reserve_commit_id, parent_node_id: request.identity.node_id,
        arm_node_id: request.arm_node_id, now_ms: current.now_ms, correlation: { ...trace, task_id: current.task.entity_id,
          action_id: request.identity.action_id, unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, communication_generation: generation } });
      return { request, transaction: reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) { const code = errorCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error; }
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private resolveDurableReceipt(result: CommitResult | null, stage: PreparedExecution, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    return resolveDurableReceipt(result, stage.epoch, epoch => this.authorized(epoch), () => this.block(failure), () => this.block(Code.StorageEpochChanged));
  }
  private isReservationCurrent(stage: PreparedExecution): boolean {
    const current = this.current(stage.request), changes = stage.transaction.reservation.changes;
    return current !== null && currentReservedTask(current.task, changes[0].replacement.version, stage.transaction.unit) && current.device.version === changes[1].replacement.version && current.device.value.communication_generation === stage.generation
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: StartupArmDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: StartupArmExecutionRequest): Promise<StartupArmExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => this.isReservationCurrent(stage) ? null : this.block(Code.ReservationInvalidated),
      new TerminalObservations(stage.transaction.unit.operation_id), observations => this.dispatch(stage, observations.values));
  }
  private async dispatch(stage: PreparedExecution, observations: readonly DeviceEvidence[]): Promise<StartupArmExecutionResult> {
    const { unit } = stage.transaction, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    return settleTerminalTicket(ticket, { operation_id: unit.operation_id, correlation: stage.draft.correlation, epoch: stage.epoch,
      generation: stage.generation }, observations, this.options.recorder, epoch => this.authorized(epoch), Code,
      code => this.block(code), (registered, saved): Promise<StartupArmExecutionResult> => this.settle(stage, registered, saved));
  }
  private async settle(stage: PreparedExecution, registered: Registered, saved: Saved): Promise<StartupArmExecutionResult> {
    const { unit } = stage.transaction;
    const build = () => {
      const current = this.current(stage.request);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ArmGenerationChanged();
      const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation, pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return startupArmCommit(transition, { commit_id: stage.request.settle_commit_id, parent_node_id: stage.request.identity.node_id,
        arm_node_id: stage.request.arm_node_id, now_ms: current.now_ms, correlation: { ...stage.draft.correlation, pico_request_id: registered.pico_request_id } });
    };
    try {
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ArmGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      throw error;
    }
  }
  private block(code: StartupArmBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
