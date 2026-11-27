import {
  currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations,
  awaitAndRecordRegistration, WaterPumpExecutionCode as Code, type SavedPumpObservation,
} from "../primitives/index.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { TerminalCode } from "../../../../../contracts/src/device-results.js";
import { pauseUnknownTitrationDose } from "./pause-unknown-titration-dose.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, Correlation, DurableReceipt, SavedDeviceFact } from "../../../../../contracts/src/journal.js";
import type { TitrationSegmentDraftInput } from "./titration-segment-effect-draft.js";
import type { SavedTitrationSegment, TitrationSegmentWriteInput } from "../../../../../contracts/src/titration-segment.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { sameVisionScope } from "../../../domain/vision-binding.js";
import { DeviceTicketStatus, SendAuthorizationMode, WithdrawStatus } from "../../../ports/device.js";
import type { DeviceEvidence, DeviceTicket, Registered } from "../../../ports/device.js";
import { PumpContextError, PumpContextErrorCode } from "../../actions/transfer/index.js";
import { watchRegisteredTitrationBrake } from "./titration-brake-dispatch.js";
import { TitrationSegmentError } from "./titration-segment-context.js";
import type { TitrationSegmentInput } from "./titration-segment-context.js";
import { watchTitrationVisionLoss } from "./titration-fault-halt.js";
import { segmentCorrelation, titrationSegmentEffectDraft } from "./titration-segment-effect-draft.js";
import { TitrationSegmentExecutionCode, TitrationSegmentExecutionStatus as Status } from "./titration-segment-execution.js";
import type { TitrationBrakeControl, TitrationSegmentCode, TitrationSegmentExecutionRequest, TitrationSegmentExecutionResult, TitrationSegmentExecutorOptions } from "./titration-segment-execution.js";
import { TitrationSegmentReservation } from "./titration-segment-transition.js";
import { TitrationVisionSession } from "./titration-vision-session.js";

type Failure = Extract<TitrationSegmentExecutionResult, { code: TitrationSegmentCode }>;
type PreparedExecution = Readonly<{ input: TitrationSegmentExecutionRequest; transaction: TitrationSegmentReservation;
  draft_input: TitrationSegmentDraftInput; correlation: Correlation; write: TitrationSegmentWriteInput; binding: VisionBinding; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class SegmentGenerationChanged extends Error {}
export class TitrationSegmentExecutor {
  private readonly options: TitrationSegmentExecutorOptions;
  private active = false;
  private blocked: TitrationSegmentCode | null = null;
  constructor(options: TitrationSegmentExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, brake?: TitrationBrakeControl, allowNextWindow?: () => boolean): Promise<TitrationSegmentExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    this.active = true;
    try { return await this.run(session, binding_id, immutableCopy(input), brake, allowNextWindow); }
    finally { this.active = false; }
  }
  private connected(session: TitrationVisionSession, binding_id: string, binding: VisionBinding): boolean {
    return sameVisionScope(TitrationVisionSession.connectedBindingOf(session, binding_id), binding);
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
    return this.options.store.reserveTitrationSegment(session, binding_id, input);
  }
  private resolveDurableReceipt(result: CommitResult | null, stage: PreparedExecution, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    return resolveDurableReceipt(result, stage.epoch, epoch => this.storageHealthy(epoch), () => this.block(failure), () => this.block(Code.StorageEpochChanged));
  }
  private prepare(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, write: TitrationSegmentWriteInput): PreparedExecution | Failure {
    const current = this.current(input), window = this.options.store.readLatestVisionWindow(input.request.task_id);
    if (!current || !window || input.request.service_instance_id !== this.options.service_instance_id) return { status: Status.Rejected, code: Code.InvalidState };
    const context: TitrationSegmentInput = { ...current, now_ms: write.now_ms, window, request: input.request, execution_identity: input.execution_identity };
    const reservation = TitrationSegmentReservation.create(context), binding = window.commit.payload.binding;
    if (!this.connected(session, binding_id, binding)) return { status: Status.Rejected, code: TitrationSegmentExecutionCode.VisionUnavailable };
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const generation = current.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![input.reserve_commit_id, input.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    const draft_input = { commit_id: input.reserve_commit_id, window_commit_id: window.commit.commit_id,
      binding, request: input.request, execution_identity: input.execution_identity, communication_generation: generation, now_ms: write.now_ms };
    return { input, transaction: reservation, draft_input, correlation: segmentCorrelation(draft_input), write, binding, epoch: gate.storage_epoch, generation };
  }
  private recordedResult(request_id: string, fallback: SavedTitrationSegment | null): TitrationSegmentExecutionResult {
    const saved = this.options.store.readTitrationSegment(request_id) ?? fallback; if (!saved) return this.block(Code.ReservationInvalidated);
    return { status: saved.settle ? Status.Succeeded : Status.Pending, receipt: structuredClone(saved.settle?.receipt ?? saved.reserve.receipt) };
  }
  private async run(session: TitrationVisionSession, binding_id: string, input: TitrationSegmentExecutionRequest, brake?: TitrationBrakeControl, allowNextWindow?: () => boolean): Promise<TitrationSegmentExecutionResult> {
    const existing = this.options.store.readTitrationSegment(input.request.request_id);
    const write: TitrationSegmentWriteInput = { request: input.request, execution_identity: input.execution_identity, commit_id: input.reserve_commit_id, now_ms: this.options.now() };
    if (existing) {
      const duplicate = await this.reserve(session, binding_id, write);
      if (duplicate?.status === WriteStatus.AlreadyCommitted) return this.recordedResult(input.request.request_id, existing);
      return duplicate?.status === WriteStatus.Rejected ? { status: Status.Rejected, code: Code.InvalidState } : this.block(Code.ReserveNotDurable);
    }
    let stage: PreparedExecution | Failure;
    try { stage = this.prepare(session, binding_id, input, write); }
    catch (error) {
      if (error instanceof TitrationSegmentError) return { status: Status.Rejected, code: error.code,
        max_available_volume_ml: error.max_available_volume_ml, suggested_volume_ml: error.suggested_volume_ml };
      if (error instanceof PumpContextError) return { status: Status.Rejected, code: error.code };
      throw error;
    }
    if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device, async () => {
      const result = await this.reserve(session, binding_id, stage.write);
      if (result?.status === WriteStatus.Rejected) return { status: Status.Rejected, code: Code.InvalidState } as const;
      if (result?.status === WriteStatus.AlreadyCommitted) return this.recordedResult(input.request.request_id, null);
      return this.resolveDurableReceipt(result, stage, Code.ReserveNotDurable);
    }, receipt => this.confirmBeforeSend(session, binding_id, stage, receipt, brake), new TerminalObservations(stage.transaction.unit.operation_id),
    async (observations, reserve) => {
      const dispatched = await this.dispatch(session, binding_id, stage, observations.values, session.connectionLoss(binding_id), brake, allowNextWindow);
      return dispatched ?? this.settleNotSent(session, binding_id, stage, reserve);
    });
  }
  private confirmBeforeSend(session: TitrationVisionSession, binding_id: string, stage: PreparedExecution, receipt: DurableReceipt, brake?: TitrationBrakeControl) {
    const current = this.current(stage.input), changes = stage.transaction.reservation.changes;
    if (!current || !currentReservedTask(current.task, changes[0].replacement.version, stage.transaction.unit)) return this.block(Code.ReservationInvalidated);
    if (!this.storageHealthy(stage.epoch)) return this.block(Code.StorageEpochChanged);
    if (this.options.device.snapshot().communication_generation !== stage.generation || current.device.value.communication_generation !== stage.generation)
      return this.settleNotSent(session, binding_id, stage, receipt, true);
    if (current.device.version !== changes[1].replacement.version) return this.block(Code.ReservationInvalidated);
    if (!this.connected(session, binding_id, stage.binding)) return this.block(TitrationSegmentExecutionCode.VisionUnavailable);
    if (!this.authorized(stage.epoch)) return this.block(Code.StorageEpochChanged);
    return brake?.signal.aborted || brake?.stopBeforeSend?.aborted ? this.settleNotSent(session, binding_id, stage, receipt) : null;
  }
  private async settleNotSent(session: TitrationVisionSession, binding_id: string, stage: PreparedExecution, reserve: DurableReceipt, deviceLost = false): Promise<TitrationSegmentExecutionResult> {
    const result = await this.options.store.settleNotSentTitrationSegment(session, binding_id, () => {
      const current = this.current(stage.input);
      if (!current) throw new PumpContextError(PumpContextErrorCode.InvalidState);
      const commit_id = stage.input.settle_commit_id;
      const transition = stage.transaction.settleNotSent(current, reserve.event_id, commit_id, deviceLost);
      return titrationSegmentEffectDraft(transition, { ...stage.draft_input, commit_id, now_ms: current.now_ms });
    });
    const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
    return "status" in receipt ? receipt : { status: Status.Succeeded, receipt };
  }
  private terminalMatches(stage: PreparedExecution, terminal: Awaited<DeviceTicket["terminal"]>, registered: Registered, evidence: DeviceEvidence): boolean {
    return terminal.status === DeviceTicketStatus.Terminal && terminal.operation_id === stage.transaction.unit.operation_id
      && terminal.communication_generation === stage.generation && terminal.pico_request_id === registered.pico_request_id
      && evidence.communication_generation === stage.generation && evidence.originating_communication_generation === stage.generation
      && evidence.pico_request_id === registered.pico_request_id && evidence.observation.kind === ObservationKind.Terminal
      && sameValue(terminal.result, evidence.observation.result);
  }
  private savedMatches(stage: PreparedExecution, fact: SavedDeviceFact, receipt: DurableReceipt, registered: Registered, evidence: DeviceEvidence): boolean {
    return fact.event_id === receipt.event_id && fact.operation_id === stage.transaction.unit.operation_id
      && fact.originating_service_instance_id === this.options.service_instance_id && fact.originating_communication_generation === stage.generation
      && fact.observed_communication_generation === stage.generation && fact.pico_request_id === registered.pico_request_id
      && sameValue(fact.observation, evidence.observation);
  }
  private watchBrake(stage: PreparedExecution, registered: Registered, observations: readonly DeviceEvidence[], brake?: TitrationBrakeControl, loss?: AbortSignal) {
    const { device, recorder, snapshot_refs, next_id } = this.options;
    const capabilities = stage.transaction.reservation.changes[0].replacement.value.snapshot.resource_profiles.SYRINGE.capabilities;
    if (!brake || !next_id || !capabilities.abort || !capabilities.stop_feedback || !capabilities.counter) return;
    if (observations.length > 0 || loss?.aborted) return;
    const finish = watchRegisteredTitrationBrake({ device, recorder, snapshot_refs, next_id }, {
      target: registered, correlation: stage.correlation, storage_epoch: stage.epoch,
      allowed: () => observations.length === 0 && !loss?.aborted && this.storageHealthy(stage.epoch) && this.authorized(stage.epoch),
    }, brake.signal);
    return finish;
  }
  private async observeDispatch(stage: PreparedExecution, observations: readonly DeviceEvidence[], loss?: AbortSignal, brake?: TitrationBrakeControl) {
    const { unit } = stage.transaction, { device, recorder, snapshot_refs, next_id } = this.options;
    const ticket = device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.correlation,
      snapshot_refs, reservation_commit_ids: [stage.input.reserve_commit_id], target_operation_id: null });
    const finishWatching = loss && next_id ? watchTitrationVisionLoss({ device, recorder, snapshot_refs, next_id }, {
      ticket, generation: stage.generation, correlation: stage.correlation, hasTerminal: () => observations.length > 0,
    }, loss) : undefined;
    const stopQueued = brake?.stopBeforeSend ? AbortSignal.any([brake.signal, brake.stopBeforeSend]) : brake?.signal;
    let withdrawn = false;
    const withdraw = () => { withdrawn = device.withdraw(ticket.ticket_id) === WithdrawStatus.Withdrawn; };
    if (stopQueued?.aborted) withdraw();
    else stopQueued?.addEventListener("abort", withdraw, { once: true });
    const registration = await awaitAndRecordRegistration(ticket, { operation_id: stage.transaction.unit.operation_id, correlation: stage.correlation,
      epoch: stage.epoch, generation: stage.generation }, this.options.recorder, epoch => this.storageHealthy(epoch))
      .finally(() => stopQueued?.removeEventListener("abort", withdraw));
    if (withdrawn) {
      await finishWatching?.();
      return null;
    }
    const finishBrake = registration?.durable ? this.watchBrake(stage, registration.registered, observations, brake, loss) : undefined;
    if (registration?.durable) brake?.registered?.(stage.transaction.appliedSpeed);
    const terminal = await ticket.terminal;
    const abort = await finishBrake?.();
    await finishWatching?.();
    return { registration, terminal, evidence: observations[0], abort };
  }
  private async dispatch(session: TitrationVisionSession, binding_id: string, stage: PreparedExecution, observations: readonly DeviceEvidence[], loss?: AbortSignal, brake?: TitrationBrakeControl, allowNextWindow?: () => boolean): Promise<TitrationSegmentExecutionResult | null> {
    if (loss?.aborted) return this.block(TitrationSegmentExecutionCode.VisionUnavailable);
    const dispatched = await this.observeDispatch(stage, observations, loss, brake);
    if (!dispatched) return null;
    const { registration, terminal, evidence, abort } = dispatched;
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (!evidence || !this.terminalMatches(stage, terminal, registration.registered, evidence)) return this.block(Code.DeviceTerminalUnavailable);
    const code = terminal.status === DeviceTicketStatus.Terminal ? terminal.result.result_code : undefined;
    return this.settleDispatched(session, binding_id, stage, registration.registered, evidence, code, abort, allowNextWindow);
  }
  private async settleDispatched(session: TitrationVisionSession, binding_id: string, stage: PreparedExecution, registered: Registered,
    evidence: DeviceEvidence, code: TerminalCode | undefined, abort?: { evidence: DeviceEvidence; correlation: Correlation },
    allowNextWindow?: () => boolean): Promise<TitrationSegmentExecutionResult> {
    const { store, recorder } = this.options;
    if (code !== TerminalCode.Unknown && store.settleTitrationSegmentBatch && recorder.prepareObservation) {
      return this.settleBatch(session, binding_id, stage, registered, evidence, code === TerminalCode.Aborted ? abort : undefined, allowNextWindow);
    }
    const saved = await recorder.recordObservation(evidence, stage.correlation);
    const control = abort && await recorder.recordObservation(abort.evidence, abort.correlation);
    if (!saved || saved.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== stage.epoch || !this.storageHealthy(stage.epoch)) return this.block(Code.ObservationNotDurable);
    if (!this.savedMatches(stage, saved.fact, saved.receipt, registered, evidence)) return this.block(Code.DeviceTerminalUnavailable);
    const settledControl = control?.status === SavedObservationStatus.Saved ? control : undefined;
    if (code === TerminalCode.Unknown && this.options.next_id) return this.pauseUnknownDose(stage, saved.fact, this.options.next_id);
    return this.settle(stage, registered, saved, code === TerminalCode.Aborted ? settledControl : undefined);
  }
  private async settleBatch(session: TitrationVisionSession, binding_id: string, stage: PreparedExecution, registered: Registered, evidence: DeviceEvidence,
    abort?: { evidence: DeviceEvidence; correlation: Correlation }, allowNextWindow?: () => boolean): Promise<TitrationSegmentExecutionResult> {
    const { store, recorder } = this.options;
    const preparedOriginal = recorder.prepareObservation!(evidence, stage.correlation);
    if (!preparedOriginal.prepared) return this.block(Code.ObservationNotDurable);
    const preparedControl = abort ? recorder.prepareObservation!(abort.evidence, abort.correlation) : undefined;
    if (preparedControl && !preparedControl.prepared) return this.block(Code.ObservationNotDurable);
    try {
      const result = await store.settleTitrationSegmentBatch!(session, binding_id, {
        original: preparedOriginal.observation,
        ...(preparedControl ? { control: preparedControl.observation } : {}),
        ...(stage.input.next_window ? { next_window: stage.input.next_window } : {}),
        ...(allowNextWindow ? { allow_next_window: allowNextWindow } : {}),
        buildSettle: ({ original, control }) => this.buildSettleDraft(stage, registered, original, control),
      });
      if (result.status !== WriteStatus.Durable) {
        const drafts = preparedControl ? [preparedOriginal.observation.draft, preparedControl.observation.draft] : [preparedOriginal.observation.draft];
        recorder.recordObservationWriteFailure?.(result.failure, drafts);
        const failure = this.resolveDurableReceipt(result.failure, stage, Code.SettleNotDurable);
        return "status" in failure ? failure : this.block(Code.SettleNotDurable);
      }
      if (result.settle_receipt.storage_epoch !== stage.epoch || !this.storageHealthy(stage.epoch)) {
        return this.block(Code.StorageEpochChanged);
      }
      return {
        status: Status.Succeeded,
        receipt: structuredClone(result.settle_receipt),
        ...(result.next_window_receipt ? { next_window_receipt: structuredClone(result.next_window_receipt) } : {}),
      };
    } catch (error) {
      if (error instanceof SegmentGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError || error instanceof TitrationSegmentError) return this.block(error.code);
      throw error;
    }
  }
  private buildSettleDraft(stage: PreparedExecution, registered: Registered, saved: SavedPumpObservation, control?: SavedPumpObservation) {
    const { unit_id, operation_id } = stage.transaction.unit;
    const { device } = this.options;
    const current = this.current(stage.input);
    if (!current || device.snapshot().communication_generation !== stage.generation) throw new SegmentGenerationChanged();
    const binding = { unit_id, operation_id, service_instance_id: this.options.service_instance_id,
      communication_generation: stage.generation, pico_request_id: registered.pico_request_id };
    const commit_id = stage.input.settle_commit_id;
    const transition = control
      ? stage.transaction.settleAbort(current, binding, { original: saved, control }, commit_id)
      : stage.transaction.settle(current, binding, saved, commit_id);
    return titrationSegmentEffectDraft(transition, { commit_id, window_commit_id: stage.draft_input.window_commit_id,
      binding: stage.binding, request: stage.input.request, execution_identity: stage.input.execution_identity, communication_generation: stage.generation,
      pico_request_id: registered.pico_request_id, now_ms: current.now_ms });
  }
  private async pauseUnknownDose(stage: PreparedExecution, fact: SavedDeviceFact, next_id: () => string): Promise<TitrationSegmentExecutionResult> {
    const { store, now } = this.options;
    const identity = { commit_id: stage.input.settle_commit_id, operation_id: next_id(), pause_id: next_id() };
    const build = () => {
      const task = store.readTask(stage.binding.task_id), segment = store.readTitrationSegment(stage.input.request.request_id);
      const draft = task && segment && pauseUnknownTitrationDose(task, segment, fact, { ...identity, now_ms: now() });
      if (!draft) throw new PumpContextError(PumpContextErrorCode.InvalidState);
      return draft;
    };
    const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await store.commit(build());
    return this.block(result.status === WriteStatus.Durable ? TitrationSegmentExecutionCode.UnknownDose : Code.SettleNotDurable);
  }
  private async settle(stage: PreparedExecution, registered: Registered, saved: SavedPumpObservation, control?: SavedPumpObservation): Promise<TitrationSegmentExecutionResult> {
    const { store } = this.options;
    try {
      const result = store.commitFromCurrent
        ? await store.commitFromCurrent(() => this.buildSettleDraft(stage, registered, saved, control))
        : await store.commit(this.buildSettleDraft(stage, registered, saved, control));
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof SegmentGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError || error instanceof TitrationSegmentError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: TitrationSegmentCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
