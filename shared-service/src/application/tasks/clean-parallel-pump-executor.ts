import { Uuid } from "../../../../contracts/src/common.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import type { IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import { WriteStatus } from "../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../contracts/src/journal.js";
import type { SimulationCleanParallelDraft } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { DeviceTicketStatus, SendAuthorizationMode } from "../../ports/device.js";
import type { DeviceTicket, Registered } from "../../ports/device.js";
import { PumpContextError } from "../actions/water-pump-context.js";
import { cleanPumpRequestMatches, cleanPumpPreparationCode } from "./clean-pump-execution.js";
import type { CleanParallelReservationLike } from "./clean-parallel-reservation.js";
import { cleanParallelEffectDraft } from "./clean-parallel-effect-draft.js";
import { CleanParallelObservations } from "./clean-parallel-observations.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";
import type { CleanParallelInput, CleanParallelFacts } from "./clean-parallel-support.js";
import type { SyringeIntakeCurrent } from "./water-syringe-motion.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "./water-pump-execution.js";
import type { WaterPumpBlockedCode, WaterPumpExecutionResult, WaterPumpExecutorOptions } from "./water-pump-execution.js";

export type CleanParallelPumpExecutionRequest<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise = ActionType.Add> = IntakePumpExecutionRequest<A>;
type Failure = Exclude<WaterPumpExecutionResult, { status: Status.Succeeded }>;
type Stage<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise> = Readonly<{ request: CleanParallelPumpExecutionRequest<A>; reservation: CleanParallelReservationLike; draft: SimulationCleanParallelDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class ParallelGenerationChanged extends Error {}
export class CleanParallelPumpExecutor<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise = ActionType.Add> {
  private readonly options: WaterPumpExecutorOptions;
  private active = false;
  private blocked: WaterPumpBlockedCode | null = null;
  constructor(options: WaterPumpExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: CleanParallelPumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); } catch { return this.block(Code.ExecutionFailed); } finally { this.active = false; }
  }
  protected matches(task: SimulationTaskEntity, request: CleanParallelPumpExecutionRequest<A>): boolean { return cleanPumpRequestMatches(task, request); }
  protected createReservation(input: CleanParallelInput): CleanParallelReservationLike { return CleanParallelReservation.create(input); }
  protected preparationCode(error: unknown) { return cleanPumpPreparationCode(error); }
  private context(request: CleanParallelPumpExecutionRequest<A>): CleanParallelInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device) return null;
    const inventories = [];
    for (const source_id of new Set([task.value.snapshot.bindings.syringe_clean, task.value.snapshot.bindings.water_pump])) {
      const inventory = this.options.store.readInventory(source_id); if (!inventory) return null; inventories.push(inventory);
    }
    return { task, device, inventories, now_ms: this.options.now(), execution_identity: request.execution_identity };
  }
  private prepare(request: CleanParallelPumpExecutionRequest<A>): Stage<A> | Failure {
    const gate = this.options.authorization(); if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = this.createReservation(context), { communication_generation: _generation, pico_request_id: _pico, member_index: _member, ...trace } = request.correlation;
      const correlation: SimulationCleanParallelDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, communication_generation: generation };
      return { request, reservation, draft: cleanParallelEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms), epoch: gate.storage_epoch, generation };
    } catch (error) {
      const code = this.preparationCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error;
    }
  }
  private authorized(epoch: number): boolean { const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch; }
  private receipt(result: CommitResult | null, stage: Stage<A>, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    if (!result || (result.status !== WriteStatus.Durable && result.status !== WriteStatus.AlreadyCommitted)) return this.block(failure);
    return this.authorized(stage.epoch) && result.receipt.storage_epoch === stage.epoch ? result.receipt : this.block(Code.StorageEpochChanged);
  }
  private current(stage: Stage<A>): SyringeIntakeCurrent | null {
    const task = this.options.store.readTask(stage.request.task_id), device = this.options.store.readDevice(this.options.device_id);
    const inventory = this.options.store.readInventory(stage.reservation.reservation.changes[2].entity_id);
    return task && device && inventory ? { task, device, inventory, now_ms: this.options.now() } : null;
  }
  private currentReservation(stage: Stage<A>): boolean {
    const current = this.current(stage), changes = stage.reservation.reservation.changes;
    return current !== null && sameValue(current.task, changes[0].replacement) && sameValue(current.device, changes[1].replacement)
      && sameValue(current.inventory, changes[2].replacement) && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: SimulationCleanParallelDraft): Promise<CommitResult | null> { try { return await this.options.store.commit(draft); } catch { return null; } }
  private async run(request: CleanParallelPumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    const reserve = this.receipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable); if ("status" in reserve) return reserve;
    if (!this.currentReservation(stage)) return this.block(Code.ReservationInvalidated);
    if (!this.authorized(stage.epoch)) return this.block(Code.StorageEpochChanged);
    const observations = new CleanParallelObservations(stage.reservation.unit.operation_id), unsubscribe = this.options.device.observe(value => observations.capture(value));
    try { return await this.dispatch(stage, observations); } finally { unsubscribe(); }
  }
  private async registration(stage: Stage<A>, ticket: DeviceTicket): Promise<Readonly<{ registered: Registered; durable: boolean }> | null> {
    const registered = await ticket.registered;
    if (registered.status !== DeviceTicketStatus.Registered || registered.operation_id !== stage.reservation.unit.operation_id || registered.communication_generation !== stage.generation) return null;
    try {
      const result = await this.options.recorder.recordRegistered(registered, stage.draft.correlation);
      return { registered, durable: result.status === WriteStatus.Durable && result.receipt.storage_epoch === stage.epoch && this.authorized(stage.epoch) };
    } catch { return { registered, durable: false }; }
  }
  private async dispatch(stage: Stage<A>, observations: CleanParallelObservations): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.reservation, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command,
      resources: stage.reservation.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation, snapshot_refs: this.options.snapshot_refs,
      reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    const registration = await this.registration(stage, ticket), terminal = await ticket.terminal, saved = await observations.save(this.options.recorder, stage.draft.correlation);
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (!observations.matches(terminal, registration.registered, stage.generation)) return this.block(Code.DeviceTerminalUnavailable);
    const facts = observations.facts(saved, stage.epoch);
    if (!facts || !this.authorized(stage.epoch)) return this.block(Code.ObservationNotDurable);
    return this.settle(stage, registration.registered, facts);
  }
  private async settle(stage: Stage<A>, registered: Registered, facts: CleanParallelFacts): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.reservation;
    try {
      const build = () => {
        const current = this.current(stage);
        if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ParallelGenerationChanged();
        const transition = stage.reservation.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id, service_instance_id: this.options.service_instance_id,
          communication_generation: stage.generation, pico_request_id: registered.pico_request_id }, facts, stage.request.settle_commit_id);
        return cleanParallelEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
      };
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.receipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ParallelGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterPumpBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
