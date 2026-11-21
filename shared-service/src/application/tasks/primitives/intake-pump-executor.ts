import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations, settleTerminalTicket } from "./durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationIntakePumpDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { DeviceEvidence, Registered } from "../../../ports/device.js";
import { PumpContextError } from "../../actions/water-pump-context.js";
import { intakePumpEffectDraft } from "./intake-pump-effect-draft.js";
import type { IntakePumpInput, IntakePumpReservation } from "./intake-pump-execution-policy.js";
import type { IntakePumpAction, IntakePumpExecutionRequest } from "./intake-pump-execution.js";
import type { IntakePumpExecutionPolicy } from "./intake-pump-execution-policy.js";
import type { SyringeIntakeCurrent } from "./water-syringe-motion.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "./water-pump-execution.js";
import type { WaterPumpBlockedCode, WaterPumpExecutionResult, WaterPumpExecutorOptions } from "./water-pump-execution.js";

type Failure = Exclude<WaterPumpExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution<A extends IntakePumpAction> = Readonly<{ request: IntakePumpExecutionRequest<A>; transaction: IntakePumpReservation; draft: SimulationIntakePumpDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class IntakeGenerationChanged extends Error {}
export abstract class IntakePumpExecutor<A extends IntakePumpAction> {
  private readonly options: WaterPumpExecutorOptions;
  private active = false;
  private blocked: WaterPumpBlockedCode | null = null;
  protected constructor(options: WaterPumpExecutorOptions, private readonly policy: IntakePumpExecutionPolicy<A>) {
    this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } };
  }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: IntakePumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }
  private context(request: IntakePumpExecutionRequest<A>): IntakePumpInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    if (!task || !device) return null;
    const inventory = this.options.store.readInventory(this.policy.inventoryId(task));
    return inventory ? { task, device, inventories: [inventory], now_ms: this.options.now(), execution_identity: request.execution_identity } : null;
  }
  private prepare(request: IntakePumpExecutionRequest<A>): PreparedExecution<A> | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.policy.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = this.policy.createReservation(context), { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationIntakePumpDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = intakePumpEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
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
  private async commit(draft: SimulationIntakePumpDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: IntakePumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeDurableTransaction(this.options.device,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => this.isReservationCurrent(stage) ? null : this.block(Code.ReservationInvalidated),
      new TerminalObservations(stage.transaction.unit.operation_id), observations => this.dispatch(stage, observations.values));
  }
  private async dispatch(stage: PreparedExecution<A>, observations: readonly DeviceEvidence[]): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.transaction, ticket = this.options.device.submit({ operation_id: unit.operation_id, unit_id: unit.unit_id,
      command: unit.command, resources: stage.transaction.resources, member_effects: unit.member_effects, correlation: stage.draft.correlation,
      snapshot_refs: this.options.snapshot_refs, reservation_commit_ids: [stage.request.reserve_commit_id], target_operation_id: null });
    return settleTerminalTicket(ticket, { operation_id: unit.operation_id, correlation: stage.draft.correlation, epoch: stage.epoch,
      generation: stage.generation }, observations, this.options.recorder, epoch => this.authorized(epoch), Code,
      code => this.block(code), (registered, saved): Promise<WaterPumpExecutionResult> => this.settleRegistered(stage, registered, saved));
  }
  private async settleRegistered(stage: PreparedExecution<A>, registered: Registered, saved: Extract<Awaited<ReturnType<WaterPumpExecutorOptions["recorder"]["recordObservation"]>>, { status: SavedObservationStatus.Saved }>): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.transaction;
    const build = () => {
      const current = this.current(stage);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new IntakeGenerationChanged();
      const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
        pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return intakePumpEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
    };
    try {
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof IntakeGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterPumpBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
