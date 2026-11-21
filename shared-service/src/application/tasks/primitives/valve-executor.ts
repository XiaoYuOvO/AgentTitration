import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations, settleTerminalTicket } from "./durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationValveEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { DeviceEvidence, DeviceFactRecorder, Registered } from "../../../ports/device.js";
import { ValveContextError } from "../../actions/valve-context-support.js";
import { valveEffectDraft } from "./valve-effect-draft.js";
import type { ValveReservation } from "./valve-execution-policy.js";
import type { ValveInput } from "./valve-transition-support.js";
import type { ValveAction, ValveExecutionRequest } from "./valve-execution.js";
import type { ValveExecutionPolicy } from "./valve-execution-policy.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "./water-valve-execution.js";
import type { WaterValveBlockedCode, WaterValveExecutionResult, WaterValveExecutorOptions } from "./water-valve-execution.js";

class ValveGenerationChanged extends Error {}
type Failure = Exclude<WaterValveExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution<A extends ValveAction> = Readonly<{ request: ValveExecutionRequest<A>; transaction: ValveReservation; draft: SimulationValveEffectDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
export abstract class ValveExecutor<A extends ValveAction> {
  private readonly options: WaterValveExecutorOptions;
  private active = false;
  private blocked: WaterValveBlockedCode | null = null;
  protected constructor(options: WaterValveExecutorOptions, private readonly policy: ValveExecutionPolicy<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: ValveExecutionRequest<A>): Promise<WaterValveExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }
  private context(request: ValveExecutionRequest<A>): ValveInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now(), execution_identity: request.execution_identity } : null;
  }
  private prepare(request: ValveExecutionRequest<A>): PreparedExecution<A> | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.policy.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = this.policy.createReservation(context), { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationValveEffectDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = valveEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
      return { request, transaction: reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) {
      const code = this.policy.errorCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error;
    }
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private resolveDurableReceipt(result: CommitResult | null, stage: PreparedExecution<A>, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    return resolveDurableReceipt(result, stage.epoch, epoch => this.authorized(epoch), () => this.block(failure), () => this.block(Code.StorageEpochChanged));
  }
  private isReservationCurrent(stage: PreparedExecution<A>): boolean {
    const current = this.context(stage.request), changes = stage.transaction.reservation.changes;
    return current !== null && currentReservedTask(current.task, changes[0].replacement.version, stage.transaction.unit) && current.device.version === changes[1].replacement.version && current.device.value.communication_generation === stage.generation
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: SimulationValveEffectDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: ValveExecutionRequest<A>): Promise<WaterValveExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => this.isReservationCurrent(stage) ? null : this.block(Code.ReservationInvalidated),
      new TerminalObservations(stage.transaction.unit.operation_id), observations => this.dispatch(stage, observations.values));
  }
  private async dispatch(stage: PreparedExecution<A>, observations: readonly DeviceEvidence[]): Promise<WaterValveExecutionResult> {
    const { unit } = stage.transaction, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    return settleTerminalTicket(ticket, { operation_id: unit.operation_id, correlation: stage.draft.correlation, epoch: stage.epoch,
      generation: stage.generation }, observations, this.options.recorder, epoch => this.authorized(epoch), Code,
      code => this.block(code), (registered, saved): Promise<WaterValveExecutionResult> => this.settleRegistered(stage, registered, saved));
  }
  private async settleRegistered(stage: PreparedExecution<A>, registered: Registered,
    saved: Extract<Awaited<ReturnType<DeviceFactRecorder["recordObservation"]>>, { status: SavedObservationStatus.Saved }>): Promise<WaterValveExecutionResult> {
    const { unit } = stage.transaction, store = this.options.store;
    const build = () => {
      const current = this.context(stage.request);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ValveGenerationChanged();
      const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
        pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return valveEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
    };
    try {
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ValveGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof ValveContextError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterValveBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
