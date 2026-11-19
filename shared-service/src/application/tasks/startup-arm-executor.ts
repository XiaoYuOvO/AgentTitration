import { Uuid } from "../../../../contracts/src/common.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { StartupArmCommit } from "../../../../contracts/src/startup-lifecycle-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceEvidence, DeviceTerminal, DeviceTicket, Registered } from "../../ports/device.js";
import { StartupInspectionError } from "../actions/startup-inspection-context.js";
import type { StartupInspectionInput } from "../actions/startup-inspection-context.js";
import { startupArmCommit } from "./startup-arm-commit.js";
import { StartupArmExecutionCode as Code, StartupArmExecutionStatus as Status } from "./startup-arm-execution.js";
import type { StartupArmBlockedCode, StartupArmExecutionRequest, StartupArmExecutionResult, StartupArmExecutorOptions } from "./startup-arm-execution.js";
import { StartupArmError, StartupArmReservation } from "./startup-arm-transition.js";

type Failure = Exclude<StartupArmExecutionResult, { status: Status.Succeeded }>;
type Stage = Readonly<{ request: StartupArmExecutionRequest; reservation: StartupArmReservation; draft: StartupArmCommit; epoch: number; generation: string }>;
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
  private prepare(request: StartupArmExecutionRequest): Stage | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const current = this.current(request);
    if (!current || !this.matches(current, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = current.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid) || request.reserve_commit_id === request.settle_commit_id) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = StartupArmReservation.create({ ...current, parent_node_id: request.identity.node_id,
        arm_node_id: request.arm_node_id, execution_identity: request.execution_identity });
      const { communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = request.correlation;
      const draft = startupArmCommit(reservation.reservation, { commit_id: request.reserve_commit_id, parent_node_id: request.identity.node_id,
        arm_node_id: request.arm_node_id, now_ms: current.now_ms, correlation: { ...trace, task_id: current.task.entity_id,
          action_id: request.identity.action_id, unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, communication_generation: generation } });
      return { request, reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) { const code = errorCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error; }
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private receipt(result: CommitResult | null, stage: Stage, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    return this.authorized(stage.epoch) && result.receipt.storage_epoch === stage.epoch ? result.receipt : this.block(Code.StorageEpochChanged);
  }
  private currentReservation(stage: Stage): boolean {
    const current = this.current(stage.request), changes = stage.reservation.reservation.changes;
    return current !== null && sameValue(current.task, changes[0].replacement) && sameValue(current.device, changes[1].replacement)
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: StartupArmCommit): Promise<CommitResult | null> {
    try { return await this.options.store.commit(draft); } catch { return null; }
  }
  private async run(request: StartupArmExecutionRequest): Promise<StartupArmExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    const reserve = this.receipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable);
    if ("status" in reserve) return reserve;
    if (!this.currentReservation(stage)) return this.block(Code.ReservationInvalidated);
    if (!this.authorized(stage.epoch)) return this.block(Code.StorageEpochChanged);
    const observations: DeviceEvidence[] = [];
    const unsubscribe = this.options.device.observe(evidence => {
      if (evidence.operation_id === stage.reservation.unit.operation_id && evidence.observation.kind === ObservationKind.Terminal && observations.length === 0) observations.push(evidence);
    });
    try { return await this.dispatch(stage, observations); } finally { unsubscribe(); }
  }
  private async registration(stage: Stage, ticket: DeviceTicket): Promise<Readonly<{ registered: Registered; durable: boolean }> | null> {
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== stage.reservation.unit.operation_id
      || registered.communication_generation !== stage.generation) return null;
    try {
      const result = await this.options.recorder.recordRegistered(registered, stage.draft.correlation);
      return { registered, durable: result.status === WriteStatus.Durable && result.receipt.storage_epoch === stage.epoch && this.authorized(stage.epoch) };
    } catch { return { registered, durable: false }; }
  }
  private terminalMatches(stage: Stage, registered: Registered, terminal: DeviceTerminal, evidence: DeviceEvidence | undefined): boolean {
    return terminal.status === DeviceTicketStatus.Terminal && evidence !== undefined && terminal.operation_id === stage.reservation.unit.operation_id
      && terminal.communication_generation === stage.generation && terminal.pico_request_id === registered.pico_request_id
      && evidence.observation.kind === ObservationKind.Terminal && sameValue(terminal.result, evidence.observation.result);
  }
  private async dispatch(stage: Stage, observations: readonly DeviceEvidence[]): Promise<StartupArmExecutionResult> {
    const { unit } = stage.reservation, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.reservation.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    const registration = await this.registration(stage, ticket), terminal = await ticket.terminal, evidence = observations[0];
    const saved = evidence ? await this.options.recorder.recordObservation(evidence, stage.draft.correlation) : null;
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (!this.terminalMatches(stage, registration.registered, terminal, evidence)) return this.block(Code.DeviceTerminalUnavailable);
    if (!saved || saved.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== stage.epoch || !this.authorized(stage.epoch)) return this.block(Code.ObservationNotDurable);
    return this.settle(stage, registration.registered, saved);
  }
  private async settle(stage: Stage, registered: Registered, saved: Saved): Promise<StartupArmExecutionResult> {
    const { unit } = stage.reservation;
    const build = () => {
      const current = this.current(stage.request);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ArmGenerationChanged();
      const transition = stage.reservation.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation, pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return startupArmCommit(transition, { commit_id: stage.request.settle_commit_id, parent_node_id: stage.request.identity.node_id,
        arm_node_id: stage.request.arm_node_id, now_ms: current.now_ms, correlation: { ...stage.draft.correlation, pico_request_id: registered.pico_request_id } });
    };
    try {
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.receipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ArmGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      throw error;
    }
  }
  private block(code: StartupArmBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
