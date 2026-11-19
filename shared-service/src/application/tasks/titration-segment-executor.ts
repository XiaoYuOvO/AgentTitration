import { Uuid } from "../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../contracts/src/device-results.js";
import { pauseUnknownTitrationDose } from "./pause-unknown-titration-dose.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt, SavedDeviceFact } from "../../../../contracts/src/journal.js";
import type { SimulationTitrationSegmentDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SavedTitrationSegment, TitrationSegmentWriteInput } from "../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { VisionBinding } from "../../../../contracts/src/vision-session.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { sameVisionScope } from "../../domain/vision-binding.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceEvidence, DeviceTicket, Registered } from "../../ports/device.js";
import { WaterPumpError } from "../actions/pump-context-support.js";
import { watchRegisteredTitrationBrake } from "./titration-brake-dispatch.js";
import { TitrationSegmentError } from "./titration-segment-context.js";
import type { TitrationSegmentInput } from "./titration-segment-context.js";
import { watchTitrationVisionLoss } from "./titration-fault-halt.js";
import { titrationSegmentEffectDraft } from "./titration-segment-effect-draft.js";
import { TitrationSegmentExecutionCode, TitrationSegmentExecutionStatus as Status } from "./titration-segment-execution.js";
import type { TitrationBrakeControl, TitrationSegmentCode, TitrationSegmentExecutionRequest, TitrationSegmentExecutionResult, TitrationSegmentExecutorOptions } from "./titration-segment-execution.js";
import { TitrationSegmentReservation } from "./titration-segment-transition.js";
import { TitrationVisionSession } from "./titration-vision-session.js";
import { WaterPumpExecutionCode as Code } from "./water-pump-execution.js";
import type { SavedPumpObservation } from "./water-syringe-motion.js";

type Failure = Extract<TitrationSegmentExecutionResult, { code: TitrationSegmentCode }>;
type Stage = Readonly<{ input: TitrationSegmentExecutionRequest; reservation: TitrationSegmentReservation;
  draft: SimulationTitrationSegmentDraft; write: TitrationSegmentWriteInput; binding: VisionBinding; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
export class TitrationSegmentExecutor {
  private readonly options: TitrationSegmentExecutorOptions;
  private active = false;
  private blocked: TitrationSegmentCode | null = null;
  constructor(options: TitrationSegmentExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, brake?: TitrationBrakeControl): Promise<TitrationSegmentExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    this.active = true;
    try { return await this.run(session, binding_id, immutableCopy(input), brake); }
    catch { return this.block(Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private connected(session: TitrationVisionSession, binding_id: string, binding: VisionBinding): boolean {
    try { return sameVisionScope(TitrationVisionSession.prototype.connectedBinding.call(session, binding_id), binding); } catch { return false; }
  }
  private current(input: TitrationSegmentExecutionRequest) {
    const task = this.options.store.readTask(input.request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now() } : null;
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private storageHealthy(epoch: number): boolean {
    const status = this.options.store.status(); return status.fault === null && status.storage_epoch === epoch;
  }
  private async reserve(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentWriteInput): Promise<CommitResult | null> {
    try { return await this.options.store.reserveTitrationSegment(session, binding_id, input); } catch { return null; }
  }
  private async commit(draft: SimulationTitrationSegmentDraft): Promise<CommitResult | null> {
    try { return await this.options.store.commit(draft); } catch { return null; }
  }
  private receipt(result: CommitResult | null, stage: Stage, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    return this.storageHealthy(stage.epoch) && result.receipt.storage_epoch === stage.epoch ? result.receipt : this.block(Code.StorageEpochChanged);
  }
  private prepare(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, write: TitrationSegmentWriteInput): Stage | Failure {
    const current = this.current(input), window = this.options.store.readLatestVisionWindow(input.request.task_id);
    if (!current || !window || input.request.service_instance_id !== this.options.service_instance_id) return { status: Status.Rejected, code: Code.InvalidState };
    const context: TitrationSegmentInput = { ...current, now_ms: write.now_ms, window, request: input.request, execution_identity: input.execution_identity };
    const reservation = TitrationSegmentReservation.create(context), binding = window.draft.payload.binding;
    if (!this.connected(session, binding_id, binding)) return { status: Status.Rejected, code: TitrationSegmentExecutionCode.VisionUnavailable };
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const generation = current.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![input.reserve_commit_id, input.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    const draft = titrationSegmentEffectDraft(reservation.reservation, { commit_id: input.reserve_commit_id, window_commit_id: window.draft.commit_id,
      binding, request: input.request, execution_identity: input.execution_identity, communication_generation: generation, now_ms: write.now_ms });
    return { input, reservation, draft, write, binding, epoch: gate.storage_epoch, generation };
  }
  private currentReservation(stage: Stage): boolean {
    const current = this.current(stage.input), changes = stage.reservation.reservation.changes;
    return current !== null && sameValue(current.task, changes[0].replacement) && sameValue(current.device, changes[1].replacement)
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private recordedResult(request_id: string, fallback: SavedTitrationSegment | null): TitrationSegmentExecutionResult {
    const saved = this.options.store.readTitrationSegment(request_id) ?? fallback; if (!saved) return this.block(Code.ReservationInvalidated);
    return { status: saved.settle ? Status.Succeeded : Status.Pending, receipt: structuredClone(saved.settle?.receipt ?? saved.reserve.receipt) };
  }
  private async run(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, brake?: TitrationBrakeControl): Promise<TitrationSegmentExecutionResult> {
    const existing = this.options.store.readTitrationSegment(input.request.request_id);
    const write: TitrationSegmentWriteInput = { request: input.request, execution_identity: input.execution_identity, commit_id: input.reserve_commit_id, now_ms: this.options.now() };
    if (existing) {
      const duplicate = await this.reserve(session, binding_id, write);
      if (duplicate?.status === WriteStatus.AlreadyCommitted) return this.recordedResult(input.request.request_id, existing);
      return duplicate?.status === WriteStatus.Rejected ? { status: Status.Rejected, code: Code.InvalidState } : this.block(Code.ReserveNotDurable);
    }
    let stage: Stage | Failure;
    try { stage = this.prepare(session, binding_id, input, write); }
    catch (error) {
      if (error instanceof TitrationSegmentError) return { status: Status.Rejected, code: error.code,
        max_available_volume_ml: error.max_available_volume_ml, suggested_volume_ml: error.suggested_volume_ml };
      if (error instanceof WaterPumpError) return { status: Status.Rejected, code: error.code };
      throw error;
    }
    if ("status" in stage) return stage;
    const result = await this.reserve(session, binding_id, stage.write);
    if (result?.status === WriteStatus.Rejected) return { status: Status.Rejected, code: Code.InvalidState };
    if (result?.status === WriteStatus.AlreadyCommitted) return this.recordedResult(input.request.request_id, null);
    const reserve = this.receipt(result, stage, Code.ReserveNotDurable); if ("status" in reserve) return reserve;
    return this.runReserved(session, binding_id, stage, reserve, brake);
  }
  private async runReserved(session: TitrationVisionSession, binding_id: string, stage: Stage, reserve: DurableReceipt,
    brake?: TitrationBrakeControl): Promise<TitrationSegmentExecutionResult> {
    if (!this.currentReservation(stage)) return this.block(Code.ReservationInvalidated);
    if (!this.connected(session, binding_id, stage.binding)) return this.block(TitrationSegmentExecutionCode.VisionUnavailable);
    if (!this.authorized(stage.epoch)) return this.block(Code.StorageEpochChanged);
    if (brake?.signal.aborted) return this.settleNotSent(session, binding_id, stage, reserve);
    const observations: DeviceEvidence[] = [];
    const unsubscribe = this.options.device.observe(evidence => {
      if (evidence.operation_id === stage.reservation.unit.operation_id && evidence.observation.kind === ObservationKind.Terminal && observations.length === 0) observations.push(immutableCopy(evidence));
    });
    try { return await this.dispatch(stage, observations, session.connectionLoss(binding_id), brake); } finally { unsubscribe(); }
  }
  private async settleNotSent(session: TitrationVisionSession, binding_id: string, stage: Stage, reserve: DurableReceipt): Promise<TitrationSegmentExecutionResult> {
    const current = this.current(stage.input);
    if (!current) return this.block(Code.ReservationInvalidated);
    const commit_id = stage.input.settle_commit_id;
    const transition = stage.reservation.settleNotSent(current, reserve.event_id, commit_id);
    const draft = titrationSegmentEffectDraft(transition, { ...stage.draft.payload, commit_id, now_ms: current.now_ms,
      execution_identity: stage.input.execution_identity, communication_generation: stage.generation });
    const result = await this.options.store.settleNotSentTitrationSegment(session, binding_id, draft);
    const receipt = this.receipt(result, stage, Code.SettleNotDurable);
    return "status" in receipt ? receipt : { status: Status.Succeeded, receipt };
  }
  private async registration(stage: Stage, ticket: DeviceTicket): Promise<Readonly<{ registered: Registered; durable: boolean }> | null> {
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== stage.reservation.unit.operation_id || registered.communication_generation !== stage.generation) return null;
    try {
      const result = await this.options.recorder.recordRegistered(registered, stage.draft.correlation);
      return { registered, durable: result.status === WriteStatus.Durable && result.receipt.storage_epoch === stage.epoch && this.storageHealthy(stage.epoch) };
    } catch { return { registered, durable: false }; }
  }
  private terminalMatches(stage: Stage, terminal: Awaited<DeviceTicket["terminal"]>, registered: Registered, evidence: DeviceEvidence): boolean {
    return terminal.status === DeviceTicketStatus.Terminal && terminal.operation_id === stage.reservation.unit.operation_id
      && terminal.communication_generation === stage.generation && terminal.pico_request_id === registered.pico_request_id
      && evidence.communication_generation === stage.generation && evidence.originating_communication_generation === stage.generation
      && evidence.pico_request_id === registered.pico_request_id && evidence.observation.kind === ObservationKind.Terminal
      && sameValue(terminal.result, evidence.observation.result);
  }
  private savedMatches(stage: Stage, fact: SavedDeviceFact, receipt: DurableReceipt, registered: Registered, evidence: DeviceEvidence): boolean {
    return fact.event_id === receipt.event_id && fact.operation_id === stage.reservation.unit.operation_id
      && fact.originating_service_instance_id === this.options.service_instance_id && fact.originating_communication_generation === stage.generation
      && fact.observed_communication_generation === stage.generation && fact.pico_request_id === registered.pico_request_id
      && sameValue(fact.observation, evidence.observation);
  }
  private watchBrake(stage: Stage, registered: Registered, observations: readonly DeviceEvidence[], brake?: TitrationBrakeControl, loss?: AbortSignal) {
    const { device, recorder, snapshot_refs, next_id } = this.options;
    const capabilities = stage.draft.changes[0].replacement.value.snapshot.resource_profiles.SYRINGE.capabilities;
    if (!brake || !next_id || !capabilities.abort || !capabilities.stop_feedback || !capabilities.counter) return;
    if (observations.length > 0 || loss?.aborted) return;
    const finish = watchRegisteredTitrationBrake({ device, recorder, snapshot_refs, next_id }, {
      target: registered, correlation: stage.draft.correlation, storage_epoch: stage.epoch,
      allowed: () => observations.length === 0 && !loss?.aborted && this.storageHealthy(stage.epoch) && this.authorized(stage.epoch),
    }, brake.signal);
    brake.registered?.();
    return finish;
  }
  private async observeDispatch(stage: Stage, observations: readonly DeviceEvidence[], loss?: AbortSignal, brake?: TitrationBrakeControl) {
    const { unit } = stage.reservation, { device, recorder, snapshot_refs, next_id } = this.options;
    const ticket = device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.reservation.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs, reservation_commit_ids: [stage.input.reserve_commit_id], target_operation_id: null });
    const finishWatching = loss && next_id ? watchTitrationVisionLoss({ device, recorder, snapshot_refs, next_id }, {
      ticket, generation: stage.generation, correlation: stage.draft.correlation, hasTerminal: () => observations.length > 0,
    }, loss) : undefined;
    const registration = await this.registration(stage, ticket);
    const finishBrake = registration?.durable ? this.watchBrake(stage, registration.registered, observations, brake, loss) : undefined;
    const terminal = await ticket.terminal;
    const abort = await finishBrake?.();
    await finishWatching?.();
    const evidence = observations[0];
    const saved = evidence ? await recorder.recordObservation(evidence, stage.draft.correlation) : null;
    const control = abort && await recorder.recordObservation(abort.evidence, abort.correlation);
    return { registration, terminal, evidence, saved, control };
  }
  private async dispatch(stage: Stage, observations: readonly DeviceEvidence[], loss?: AbortSignal, brake?: TitrationBrakeControl): Promise<TitrationSegmentExecutionResult> {
    if (loss?.aborted) return this.block(TitrationSegmentExecutionCode.VisionUnavailable);
    const { registration, terminal, evidence, saved, control } = await this.observeDispatch(stage, observations, loss, brake);
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (!evidence || !this.terminalMatches(stage, terminal, registration.registered, evidence)) return this.block(Code.DeviceTerminalUnavailable);
    if (!saved || saved.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== stage.epoch || !this.storageHealthy(stage.epoch)) return this.block(Code.ObservationNotDurable);
    if (!this.savedMatches(stage, saved.fact, saved.receipt, registration.registered, evidence)) return this.block(Code.DeviceTerminalUnavailable);
    const code = terminal.status === DeviceTicketStatus.Terminal ? terminal.result.result_code : undefined;
    const settledControl = control?.status === SavedObservationStatus.Saved ? control : undefined;
    return this.finishSegment(stage, registration.registered, saved, code, settledControl, loss?.aborted || brake?.signal.aborted);
  }
  private finishSegment(stage: Stage, registered: Registered, saved: SavedPumpObservation, code?: TerminalCode,
    control?: SavedPumpObservation, stopping?: boolean): Promise<TitrationSegmentExecutionResult> {
    if (stopping && code === TerminalCode.Unknown) return this.pauseUnknownDose(stage, saved.fact);
    return this.settle(stage, registered, saved, code === TerminalCode.Aborted ? control : undefined);
  }
  private async pauseUnknownDose(stage: Stage, fact: SavedDeviceFact): Promise<TitrationSegmentExecutionResult> {
    const { store, next_id, now } = this.options;
    const task = store.readTask(stage.binding.task_id);
    const segment = store.readTitrationSegment(stage.input.request.request_id);
    if (!task || !segment || !next_id) return this.block(Code.ReservationInvalidated);
    const draft = pauseUnknownTitrationDose(task, segment, fact, {
      commit_id: stage.input.settle_commit_id, operation_id: next_id(), pause_id: next_id(), now_ms: now(),
    });
    if (!draft) return this.block(Code.ReservationInvalidated);
    const result = await store.commit(draft);
    return this.block(result.status === WriteStatus.Durable ? TitrationSegmentExecutionCode.UnknownDose : Code.SettleNotDurable);
  }
  private async settle(stage: Stage, registered: Registered, saved: SavedPumpObservation, control?: SavedPumpObservation): Promise<TitrationSegmentExecutionResult> {
    const current = this.current(stage.input);
    if (!current || this.options.device.snapshot().communication_generation !== stage.generation) return this.block(Code.CommunicationGenerationChanged);
    const { unit_id, operation_id } = stage.reservation.unit;
    try {
      const binding = { unit_id, operation_id, service_instance_id: this.options.service_instance_id,
        communication_generation: stage.generation, pico_request_id: registered.pico_request_id };
      const commit_id = stage.input.settle_commit_id;
      const transition = control
        ? stage.reservation.settleAbort(current, binding, { original: saved, control }, commit_id)
        : stage.reservation.settle(current, binding, saved, commit_id);
      const draft = titrationSegmentEffectDraft(transition, { commit_id: stage.input.settle_commit_id, window_commit_id: stage.draft.payload.window_commit_id,
        binding: stage.binding, request: stage.input.request, execution_identity: stage.input.execution_identity, communication_generation: stage.generation,
        pico_request_id: registered.pico_request_id, now_ms: current.now_ms });
      const receipt = this.receipt(await this.commit(draft), stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof WaterPumpError || error instanceof TitrationSegmentError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: TitrationSegmentCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
