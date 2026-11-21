import { currentReservedTask, resolveDurableReceipt, executeDurableTransaction, TerminalObservations, settleTerminalTicket } from "./durable-device-transaction.js";
import { Uuid } from "../../../../../contracts/src/common.js";
import { SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationPumpEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { DeviceEvidence, Registered } from "../../../ports/device.js";
import { PumpContextError } from "../../actions/pump-context-support.js";
import type { WaterPumpInput } from "../../actions/water-pump-context.js";
import { pumpEffectDraft } from "./pump-effect-draft.js";
import type { PumpReservation } from "./pump-execution-policy.js";
import type { PumpAction, PumpExecutionRequest } from "./pump-execution.js";
import type { PumpExecutionPolicy } from "./pump-execution-policy.js";
import { WaterPumpExecutionCode as Code, WaterPumpExecutionStatus as Status } from "./water-pump-execution.js";
import type { WaterPumpBlockedCode, WaterPumpExecutionResult, WaterPumpExecutorOptions } from "./water-pump-execution.js";

type Failure = Exclude<WaterPumpExecutionResult, { status: Status.Succeeded }>;
type PreparedExecution<A extends PumpAction> = Readonly<{ request: PumpExecutionRequest<A>; transaction: PumpReservation; draft: SimulationPumpEffectDraft; epoch: number; generation: string }>;
const validId = createValidator(Uuid);
class PumpGenerationChanged extends Error {}
export abstract class PumpExecutor<A extends PumpAction> {
  private readonly options: WaterPumpExecutorOptions;
  private active = false;
  private blocked: WaterPumpBlockedCode | null = null;
  protected constructor(options: WaterPumpExecutorOptions, private readonly policy: PumpExecutionPolicy<A>) { this.options = { ...options, snapshot_refs: { ...options.snapshot_refs } }; }
  status() { return { active: this.active, blocked: this.blocked !== null, code: this.blocked }; }
  async execute(input: PumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    if (this.blocked !== null) return { status: Status.Blocked, code: Code.ExecutorBlocked };
    if (this.active) return { status: Status.Rejected, code: Code.ExecutorBusy };
    const request = immutableCopy(input); this.active = true;
    try { return await this.run(request); }
    finally { this.active = false; }
  }
  private context(request: PumpExecutionRequest<A>): WaterPumpInput | null {
    const task = this.options.store.readTask(request.task_id), device = this.options.store.readDevice(this.options.device_id);
    return task && device ? { task, device, now_ms: this.options.now(), execution_identity: request.execution_identity } : null;
  }
  private prepare(request: PumpExecutionRequest<A>): PreparedExecution<A> | Failure {
    const gate = this.options.authorization();
    if (gate.mode !== SendAuthorizationMode.Normal) return this.block(Code.StorageUnavailable);
    const context = this.context(request);
    if (!context || !this.policy.matches(context.task, request)) return { status: Status.Rejected, code: Code.InvalidState };
    const generation = context.device.value.communication_generation;
    if (generation === null || this.options.device.snapshot().communication_generation !== generation) return { status: Status.Rejected, code: Code.CommunicationGenerationChanged };
    if (![request.reserve_commit_id, request.settle_commit_id].every(id => validId(id).valid)) return { status: Status.Rejected, code: Code.InvalidState };
    try {
      const reservation = this.policy.createReservation(context), { communication_generation: _generation, pico_request_id: _pico, ...trace } = request.correlation;
      const correlation: SimulationPumpEffectDraft["correlation"] = { ...trace, task_id: request.task_id, action_id: request.identity.action_id,
        unit_id: reservation.unit.unit_id, operation_id: reservation.unit.operation_id, member_index: 0, communication_generation: generation };
      const draft = pumpEffectDraft(reservation.reservation, request.reserve_commit_id, correlation, context.now_ms);
      return { request, transaction: reservation, draft, epoch: gate.storage_epoch, generation };
    } catch (error) {
      if (error instanceof PumpContextError) return { status: Status.Rejected, code: error.code }; throw error;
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
  private async commit(draft: SimulationPumpEffectDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: PumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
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
  private async settleRegistered(stage: PreparedExecution<A>, registered: Registered,
    saved: Extract<Awaited<ReturnType<WaterPumpExecutorOptions["recorder"]["recordObservation"]>>, { status: SavedObservationStatus.Saved }>): Promise<WaterPumpExecutionResult> {
    const { unit } = stage.transaction;
    const build = () => {
      const current = this.context(stage.request);
      if (!current || this.options.device.snapshot().communication_generation !== stage.generation) throw new PumpGenerationChanged();
      const transition = stage.transaction.settle(current, { unit_id: unit.unit_id, operation_id: unit.operation_id,
        service_instance_id: this.options.service_instance_id, communication_generation: stage.generation,
        pico_request_id: registered.pico_request_id }, saved, stage.request.settle_commit_id);
      return pumpEffectDraft(transition, stage.request.settle_commit_id, stage.draft.correlation, current.now_ms);
    };
    try {
      const store = this.options.store;
      const result = store.commitFromCurrent ? await store.commitFromCurrent(build) : await this.commit(build());
      const receipt = this.resolveDurableReceipt(result, stage, Code.SettleNotDurable);
      return "status" in receipt ? receipt : { status: Status.Succeeded, receipt: structuredClone(receipt) };
    } catch (error) {
      if (error instanceof PumpGenerationChanged) return this.block(Code.CommunicationGenerationChanged);
      if (error instanceof PumpContextError) return this.block(error.code);
      throw error;
    }
  }
  private block(code: WaterPumpBlockedCode): Failure { this.blocked = code; return { status: Status.Blocked, code }; }
}
