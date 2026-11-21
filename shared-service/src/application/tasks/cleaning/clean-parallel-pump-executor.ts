import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, awaitAndRecordRegistration } from "../primitives/durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import type { ActionType } from "../../../../../contracts/src/plan.js";
import type { IntakePumpExecutionRequest } from "../primitives/intake-pump-execution.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationCleanParallelDraft } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { Registered } from "../../../ports/device.js";
import { PumpContextError } from "../../actions/water-pump-context.js";
import { cleanPumpRequestMatches, cleanPumpPreparationCode } from "./clean-pump-execution.js";
import type { DeliveredPostCleanParallelReservation } from "./delivered-post-clean-parallel-transition.js";
import type { StandaloneCleanParallelReservation } from "./standalone-clean-parallel-transition.js";
import { cleanParallelEffectDraft } from "./clean-parallel-effect-draft.js";
import { CleanParallelObservations } from "./clean-parallel-observations.js";
import { CleanParallelReservation } from "./clean-parallel-transition.js";
import type { CleanParallelInput, CleanParallelFacts } from "./clean-parallel-support.js";
import type { SyringeIntakeCurrent } from "../primitives/water-syringe-motion.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "../primitives/water-pump-execution.js";
import type { WaterPumpBlockedCode, WaterPumpExecutionResult, WaterPumpExecutorOptions } from "../primitives/water-pump-execution.js";

export type CleanParallelReservationLike = CleanParallelReservation | StandaloneCleanParallelReservation | DeliveredPostCleanParallelReservation;
export type CleanParallelPumpExecutionRequest<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise | ActionType.Titrate = ActionType.Add> = IntakePumpExecutionRequest<A>;
type Failure = Exclude<WaterPumpExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise | ActionType.Titrate> = Readonly<{ request: CleanParallelPumpExecutionRequest<A>; transaction: CleanParallelReservationLike; draft: SimulationCleanParallelDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class ParallelGenerationChanged extends Error {}
export class CleanParallelPumpExecutor<A extends ActionType.Add | ActionType.Clean | ActionType.Dropwise | ActionType.Titrate = ActionType.Add> {
  private readonly options: WaterPumpExecutorOptions;
  private active = false;
  private blocked: WaterPumpBlockedCode | null = null;
  constructor(options: WaterPumpExecutorOptions) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: CleanParallelPumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }  finally { this.active = false; }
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
  private prepare(request: CleanParallelPumpExecutionRequest<A>): PreparedExecution<A> | Failure {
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
      return { request, transaction: reservation, draft: cleanParallelEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms), epoch: gate.storage_epoch, generation };
    } catch (error) {
      const code = this.preparationCode(error); if (code !== null) return { status: Status.Rejected, code }; throw error;
    }
  }
  private authorized(epoch: number): boolean { const gate = this.options.authorization(); return gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === epoch; }
  private resolveDurableReceipt(result: CommitResult | null, stage: PreparedExecution<A>, failure: Code.ReserveNotDurable | Code.SettleNotDurable): DurableReceipt | Failure {
    return resolveDurableReceipt(result, stage.epoch, epoch => this.authorized(epoch), () => this.block(failure), () => this.block(Code.StorageEpochChanged));
  }
  private current(stage: PreparedExecution<A>): SyringeIntakeCurrent | null {
    const task = this.options.store.readTask(stage.request.task_id), device = this.options.store.readDevice(this.options.device_id);
    const inventory = this.options.store.readInventory(stage.transaction.reservation.changes[2].entity_id);
    return task && device && inventory ? { task, device, inventory, now_ms: this.options.now() } : null;
  }
  private isReservationCurrent(stage: PreparedExecution<A>): boolean {
    const current = this.current(stage), changes = stage.transaction.reservation.changes;
    return current !== null && currentReservedTask(current.task, changes[0].replacement.version, stage.transaction.unit) && current.device.version === changes[1].replacement.version && current.device.value.communication_generation === stage.generation
      && current.inventory.version === changes[2].replacement.version && this.options.device.snapshot().communication_generation === stage.generation;
  }
  private async commit(draft: SimulationCleanParallelDraft): Promise<CommitResult | null> { return this.options.store.commit(draft); }
  private async run(request: CleanParallelPumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => this.isReservationCurrent(stage) ? null : this.block(Code.ReservationInvalidated),
      new CleanParallelObservations(stage.transaction.unit.operation_id), observations => this.dispatch(stage, observations));
  }
  private async dispatch(stage: PreparedExecution<A>, observations: CleanParallelObservations): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.transaction, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id, command: unit.command,
      resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation, snapshot_refs: this.options.snapshot_refs,
      reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    const registration = await awaitAndRecordRegistration(ticket, { operation_id: stage.transaction.unit.operation_id, correlation: stage.draft.correlation, epoch: stage.epoch, generation: stage.generation }, this.options.recorder, epoch => this.authorized(epoch)), terminal = await ticket.terminal, saved = await observations.save(this.options.recorder, stage.draft.correlation);
    if (!registration) return this.block(Code.DeviceNotRegistered);
    if (!registration.durable) return this.block(Code.RegistrationNotDurable);
    if (!observations.matches(terminal, registration.registered, stage.generation)) return this.block(Code.DeviceTerminalUnavailable);
    const facts = observations.facts(saved, stage.epoch);
    if (!facts || !this.authorized(stage.epoch)) return this.block(Code.ObservationNotDurable);
    return this.settle(stage, registration.registered, facts);
  }
  private async settle(stage: PreparedExecution<A>, registered: Registered, facts: CleanParallelFacts): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.transaction;
    try {
      const build = () => {
        const current = this.current(stage);
        if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new ParallelGenerationChanged();
        const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id, service_instance_id: this.options.service_instance_id,
          communication_generation: stage.generation, pico_request_id: registered.pico_request_id }, facts, stage.request.settle_commit_id);
        return cleanParallelEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
      };
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof ParallelGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterPumpBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
