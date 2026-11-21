import { Uuid } from "../../../../contracts/src/common.js";
import { ObservationKind, SavedObservationStatus, WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationValveEffectDraft } from "../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceEvidence, DeviceFactRecorder, DeviceTicket, Registered } from "../../ports/device.js";
import { ValveContextError } from "../actions/valve-context-support.js";
import { valveEffectDraft } from "./valve-effect-draft.js";
import { createValveReservation } from "./valve-reservation.js";
import type { ValveReservation } from "./valve-reservation.js";
import type { ValveInput } from "./valve-transition-support.js";
import type { ValveAction, ValveExecutionRequest } from "./valve-execution.js";
import type { ValveExecutorScope } from "./valve-executor-scope.js";
import { WaterValveExecutionCode as Code, WaterValveExecutionStatus as Status } from "./water-valve-execution.js";
import type { WaterValveBlockedCode, WaterValveExecutionResult, WaterValveExecutorOptions } from "./water-valve-execution.js";

class ValveGenerationChanged extends Error {}
type Failure = Exclude<WaterValveExecutionResult, { status: Status.Succeeded }>;
type Stage<A extends ValveAction> = Readonly<{ request: ValveExecutionRequest<A>; reservation: ValveReservation; draft: SimulationValveEffectDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
export abstract class ValveExecutor<A extends ValveAction> {
  private readonly options: WaterValveExecutorOptions;
  private active = false;
  private blocked: WaterValveBlockedCode | null = null;
  protected constructor(options: WaterValveExecutorOptions, private readonly scope: ValveExecutorScope<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: ValveExecutionRequest<A>): Promise<WaterValveExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    catch { return this.block(Code.ExecutionFailed); }
    finally { this.active = false; }
  }
  private context(request: ValveExecutionRequest<A>): ValveInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now(), execution_identity: request.execution_identity } : null;
  }
  private prepare(request: ValveExecutionRequest<A>): Stage<A> | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.scope.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = createValveReservation(context), { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationValveEffectDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = valveEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
      return { request, reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) {
      const code = this.scope.errorCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error;
    }
  }
  private authorized(epoch: number): boolean {
    const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch;
  }
  private receipt(result: CommitResult | null, stage: Stage<A>, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    return this.authorized(stage.epoch) && result.receipt.storage_epoch === stage.epoch ? result.receipt : this.block(Code.StorageEpochChanged);
  }
  private currentReservation(stage: Stage<A>): boolean {
    const current = this.context(stage.request), changes = stage.reservation.reservation.changes;
    return current !== null && sameValue(current.task, changes[0].replacement) && sameValue(current.device, changes[1].replacement)
      && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: SimulationValveEffectDraft): Promise<CommitResult | null> {
    try { return await this.options.store.commit(draft); } catch { return null; }
  }
  private async run(request: ValveExecutionRequest<A>): Promise<WaterValveExecutionResult> {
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
  private async registration(stage: Stage<A>, ticket: DeviceTicket): Promise<Readonly<{ registered: Registered; durable: boolean }> | null> {
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== stage.reservation.unit.operation_id
      || registered.communication_generation !== stage.generation) return null;
    try {
      const result = await this.options.recorder.recordRegistered(registered, stage.draft.correlation);
      return { registered, durable: result.status === WriteStatus.Durable && result.receipt.storage_epoch === stage.epoch && this.authorized(stage.epoch) };
    } catch { return { registered, durable: false }; }
  }
  private async dispatch(stage: Stage<A>, observations: readonly DeviceEvidence[]): Promise<WaterValveExecutionResult> {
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
    if (!saved || saved.status !== SavedObservationStatus.Saved || saved.receipt.storage_epoch !== stage.epoch || !this.authorized(stage.epoch)) return this.block(Code.ObservationNotDurable);
    return this.settleRegistered(stage, registration.registered, saved);
  }
  private async settleRegistered(stage: Stage<A>, registered: Registered,
    saved: Extract<Awaited<ReturnType<DeviceFactRecorder["recordObservation"]>>, { status: SavedObservationStatus.Saved }>): Promise<WaterValveExecutionResult> {
    const { unit } = stage.reservation, store = this.options.store;
    const build = () => {
      const current = this.context(stage.request);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ValveGenerationChanged();
      const transition = stage.reservation.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
        pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return valveEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
    };
    try {
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.receipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ValveGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof ValveContextError) return this.block(error.code);
      return this.block(Code.SettleNotDurable);
    }
  }
  private block(code: WaterValveBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
