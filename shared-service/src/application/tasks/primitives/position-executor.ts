import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations, settleTerminalTicket } from "./durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../../contracts/src/device-results.js";
import type { TaskFaultLockDraft } from "../../../../../contracts/src/task-commit.js";
import { preparePositionFaultPause } from "./position-fault-pause.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt, SavedDeviceObservationResult } from "../../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft, SimulationPositionEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { DeviceEvidence, Registered } from "../../../ports/device.js";
import type { PositionReservation } from "./position-execution-policy.js";
import type { PositionAction, PositionExecutionRequest, PositionAdvanceRequest } from "./position-execution.js";
import type { PositionExecutionPolicy } from "./position-execution-policy.js";
import { positionEffectDraft } from "./position-effect-draft.js";
import { WaterPositionError, WaterPositionErrorCode } from "./position-transition-support.js";
import type { PositionTransitionInput } from "./position-transition-support.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "./water-position-execution.js";
import type { WaterPositionBlockedCode, WaterPositionExecutionResult, WaterPositionExecutorOptions } from "./water-position-execution.js";

type Failure = Exclude<WaterPositionExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution<A extends PositionAction> = Readonly<{ request: PositionExecutionRequest<A>; transaction: PositionReservation;
  draft: SimulationPositionEffectDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class PositionGenerationChanged extends Error {}
export abstract class PositionExecutor<A extends PositionAction> {
  private readonly options: WaterPositionExecutorOptions;
  private active = false;
  private blocked: WaterPositionBlockedCode | null = null;
  protected constructor(options: WaterPositionExecutorOptions, private readonly policy: PositionExecutionPolicy<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: PositionExecutionRequest<A>): Promise<WaterPositionExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }
  async advance(input: PositionAdvanceRequest<A>): Promise<WaterPositionExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.runAdvance(request); }
    finally { this.active = false; }
  }
  private async runAdvance(request: PositionAdvanceRequest<A>): Promise<WaterPositionExecutionResult> {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device || !this.policy.matches(task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    if (![request.operation_id, request.commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    let draft: SimulationPositionAdvanceDraft;
    try { draft = this.policy.prepareAdvance({ task, device, now_ms: this.options.now(), parent_node_id: request.identity.node_id }, request.commit_id,
      { ...request.correlation, operation_id: request.operation_id }); }
    catch (error) { const code = this.policy.errorCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error; }
    const result = await this.commit(draft);
    if (result?.status === WriteStatus.Rejected && this.advanceControlChanged(task, device, gate.storage_epoch, generation)) {
      return { status: Status.Rejected, code: Code.AdvanceControlChanged };
    }
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(Code.AdvanceNotDurable);
    if (!this.authorized(gate.storage_epoch) || result.receipt.storage_epoch !== gate.storage_epoch) return this.block(Code.StorageEpochChanged);
    if (this.options.device.snapshot().communication_generation !== generation) return this.block(Code.CommunicationGenerationChanged);
    return { status: Status.Succeeded, receipt: structuredClone(result.receipt) };
  }
  private advanceControlChanged(task: PositionTransitionInput["task"], device: PositionTransitionInput["device"], epoch: number, generation: string): boolean {
    return this.authorized(epoch) && this.options.device.snapshot().communication_generation === generation
      && matchesPublishedEntity(this.options.store.readDevice(this.options.device_id), device)
      && this.policy.advanceControlChanged(task, this.options.store.readTask(task.entity_id));
  }
  private context(request: PositionExecutionRequest<A>): PositionTransitionInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now(), execution_identity: request.execution_identity, parent_node_id: request.identity.node_id } : null;
  }
  private prepare(request: PositionExecutionRequest<A>): PreparedExecution<A> | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.policy.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) {
      return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    }
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = this.policy.createReservation(context);
      const { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationPositionEffectDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = positionEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
      return { request, transaction: reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) {
      const code = this.policy.errorCode(error); if (code !== null) return { status: Status.Rejected, code };
      throw error;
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
  private async commit(draft: SimulationPositionEffectDraft | SimulationPositionAdvanceDraft | TaskFaultLockDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: PositionExecutionRequest<A>): Promise<WaterPositionExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => this.isReservationCurrent(stage) ? null : this.block(Code.ReservationInvalidated),
      new TerminalObservations(stage.transaction.unit.operation_id), observations => this.dispatch(stage, observations.values));
  }
  private async dispatch(stage: PreparedExecution<A>, observations: readonly DeviceEvidence[]): Promise<WaterPositionExecutionResult> {
    const { unit } = stage.transaction, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    return settleTerminalTicket(ticket, { operation_id: unit.operation_id, correlation: stage.draft.correlation, epoch: stage.epoch,
      generation: stage.generation }, observations, this.options.recorder, epoch => this.authorized(epoch), Code,
      code => this.block(code), (registered, saved): Promise<WaterPositionExecutionResult> => saved.fact.observation.kind === ObservationKind.Terminal && saved.fact.observation.result.result_code !== TerminalCode.Ok
        ? this.lockFault(stage, registered, saved) : this.settle(stage, registered, saved));
  }
  private async settle(stage: PreparedExecution<A>, registered: Registered, saved: Extract<SavedDeviceObservationResult, { status: SavedObservationStatus.Saved }>): Promise<WaterPositionExecutionResult> {
    const { unit } = stage.transaction;
    try {
      const build = () => {
        const current = this.context(stage.request);
        if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new PositionGenerationChanged();
        const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
          service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
          pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
        return positionEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
      };
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof PositionGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof WaterPositionError) return this.block(error.code);
      throw error;
    }
  }
  private async lockFault(stage: PreparedExecution<A>, registered: Registered, saved: Extract<SavedDeviceObservationResult, { status: SavedObservationStatus.Saved }>): Promise<Failure> {
    const { fact, receipt } = saved;
    if (fact.event_id !== receipt.event_id || fact.originating_service_instance_id !== this.options.service_instance_id
      || fact.originating_communication_generation !== registered.communication_generation || fact.pico_request_id !== registered.pico_request_id) {
      return this.block(Code.DeviceTerminalUnavailable);
    }
    const store = this.options.store, { task_id, settle_commit_id } = stage.request;
    const candidate: { draft?: TaskFaultLockDraft } = {};
    const build = () => {
      const task = store.readTask(task_id);
      if (this.options.device.snapshot().communication_generation !== stage.generation) throw new PositionGenerationChanged();
      const draft = task && preparePositionFaultPause(task, fact, { commit_id: settle_commit_id,
        pause_id: task.value.pause?.pause_id ?? settle_commit_id, now_ms: this.options.now() });
      if (!draft) throw new WaterPositionError(WaterPositionErrorCode.InvalidFact);
      candidate.draft = draft;
      return draft;
    };
    try {
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const written = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      if ("status" in written) return written;
      const published = candidate.draft && matchesPublishedEntity(store.readTask(task_id), candidate.draft.changes[0].replacement);
      return this.block(published ? WaterPositionErrorCode.InvalidFact : Code.SettleNotDurable);
    } catch (error) {
      if (error instanceof PositionGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof WaterPositionError) return this.block(Code.SettleNotDurable);
      throw error;
    }
  }
  private block(code: WaterPositionBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
