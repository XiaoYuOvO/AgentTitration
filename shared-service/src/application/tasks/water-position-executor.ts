import { Uuid } from "../../../../contracts/src/common.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationPositionAdvanceDraft, SimulationPositionEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceEvidence, DeviceTicket, Registered } from "../../ports/device.js";
import { prepareWaterPositionAdvance } from "./water-position-advance.js";
import { positionEffectDraft } from "./position-effect-draft.js";
import { WaterPositionError, WaterPositionReservation } from "./water-position-transition.js";
import type { WaterPositionInput } from "./water-position-transition.js";
import { WaterPositionExecutionCode as Code, WaterPositionExecutionStatus as Status } from "./water-position-execution.js";
import type { WaterPositionAdvanceRequest, WaterPositionBlockedCode, WaterPositionExecutionRequest, WaterPositionExecutionResult, WaterPositionExecutorOptions } from "./water-position-execution.js";

type Failure = Exclude<WaterPositionExecutionResult, { status: Status.Succeeded }>;
type Stage = Readonly<{ request: WaterPositionExecutionRequest; reservation: WaterPositionReservation;
  draft: SimulationPositionEffectDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
function matchesRequest(task: SimulationTaskEntity, request: Pick<WaterPositionExecutionRequest, "expected_task_version" | "identity">): boolean {
  const progress = task.value.progress;
  return progress?.action === ActionType.Water && task.value.task_version === request.expected_task_version
    && progress.action_id === request.identity.action_id && progress.action_index === request.identity.action_index
    && progress.transfer_progress?.node_id === request.identity.node_id;
}
export class WaterPositionExecutor {
  private readonly options: WaterPositionExecutorOptions;
  private active = false;
  private blocked: WaterPositionBlockedCode | null = null;
  constructor(options: WaterPositionExecutorOptions) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: WaterPositionExecutionRequest): Promise<WaterPositionExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    catch { return this.block(Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  async advance(input: WaterPositionAdvanceRequest): Promise<WaterPositionExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.runAdvance(request); }
    catch { return this.block(Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private async runAdvance(request: WaterPositionAdvanceRequest): Promise<WaterPositionExecutionResult> {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device || !matchesRequest(task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    if (![request.operation_id, request.commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    let draft: SimulationPositionAdvanceDraft;
    try { draft = prepareWaterPositionAdvance({ task, device, now_ms: this.options.now() }, request.commit_id,
      { ...request.correlation, operation_id: request.operation_id }); }
    catch (error) { if (error instanceof WaterPositionError) return { status: Status.Rejected, code: error.code }; throw error; }
    const result = await this.commit(draft);
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(Code.AdvanceNotDurable);
    if (!this.authorized(gate.storage_epoch) || result.receipt.storage_epoch !== gate.storage_epoch) return this.block(Code.StorageEpochChanged);
    if (this.options.device.snapshot().communication_generation !== generation) return this.block(Code.CommunicationGenerationChanged);
    return { status: Status.Succeeded, receipt: structuredClone(result.receipt) };
  }
  private context(request: WaterPositionExecutionRequest): WaterPositionInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now(), execution_identity: request.execution_identity } : null;
  }
  private prepare(request: WaterPositionExecutionRequest): Stage | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !matchesRequest(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) {
      return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    }
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = WaterPositionReservation.create(context);
      const { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationPositionEffectDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = positionEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
      return { request, reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) {
      if (error instanceof WaterPositionError) return { status: Status.Rejected, code: error.code };
      throw error;
    }
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private receipt(result: CommitResult | null, stage: Stage, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    return this.authorized(stage.epoch) && result.receipt.storage_epoch === stage.epoch ? result.receipt : this.block(Code.StorageEpochChanged);
  }
  private currentReservation(stage: Stage): boolean {
    const current = this.context(stage.request), changes = stage.reservation.reservation.changes;
    return current !== null && sameValue(current.task, changes[0].replacement) && sameValue(current.device, changes[1].replacement)
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: SimulationPositionEffectDraft | SimulationPositionAdvanceDraft): Promise<CommitResult | null> {
    try { return await this.options.store.commit(draft); } catch { return null; }
  }
  private async run(request: WaterPositionExecutionRequest): Promise<WaterPositionExecutionResult> {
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
  private async dispatch(stage: Stage, observations: readonly DeviceEvidence[]): Promise<WaterPositionExecutionResult> {
    const { unit } = stage.reservation, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.reservation.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    const registration = await this.registration(stage, ticket), terminal = await ticket.terminal, evidence = observations[0];
    const saved = evidence ? await this.options.recorder.recordObservation(evidence, stage.draft.correlation) : null;
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (terminal.status !== DeviceTicketStatus.Terminal || !evidence || terminal.operation_id !== unit.operation_id
      || terminal.communication_generation !== stage.generation || terminal.pico_request_id !== registration.registered.pico_request_id
      || evidence.observation.kind !== ObservationKind.Terminal || !sameValue(terminal.result, evidence.observation.result)) return this.block(Code.DeviceTerminalUnavailable);
    if (!saved || saved.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== stage.epoch
      || !this.authorized(stage.epoch)) return this.block(Code.ObservationNotDurable);
    const current = this.context(stage.request);
    if (!current || this.options.device.snapshot().communication_generation !== stage.generation) return this.block(Code.CommunicationGenerationChanged);
    try {
      const transition = stage.reservation.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
        pico_request_id: registration.registered.pico_request_id }, saved, stage.request.settle_commit_id);
      const draft = positionEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
      const receipt = this.receipt(await this.commit(draft), stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof WaterPositionError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterPositionBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
