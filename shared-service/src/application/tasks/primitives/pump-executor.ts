import { checkReservationRequest, isDeviceReservationCurrent } from "./device-reservation-checks.js";
import { resolveDurableReceipt, executeReservedCommand } from "./durable-device-transaction.js";
import { SavedObservationStatus } from "../../../../../contracts/src/journal.js";
import type { CommitResult, DurableReceipt } from "../../../../../contracts/src/journal.js";
import type { SimulationPumpEffectDraft } from "../../../../../contracts/src/simulation-commit.js";
import { immutableCopy } from "../../../domain/collections.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import type { Registered } from "../../../ports/device.js";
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
    const checked = checkReservationRequest(this.context(request), task => this.policy.matches(task, request), request, this.options.device, Code);
    if ("code" in checked) return { status: Status.Rejected, code: checked.code };
    const { context, generation } = checked;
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
  private async commit(draft: SimulationPumpEffectDraft): Promise<CommitResult | null> {
    return this.options.store.commit(draft);
  }
  private async run(request: PumpExecutionRequest<A>): Promise<WaterPumpExecutionResult> {
    const stage = this.prepare(request); if ("status" in stage) return stage;
    return executeReservedCommand(this.options, stage,
      async () => this.resolveDurableReceipt(await this.commit(stage.draft), stage, Code.ReserveNotDurable),
      () => isDeviceReservationCurrent(this.context(stage.request), stage, this.options.device) ? null : this.block(Code.ReservationInvalidated),
      Code, code => this.block(code),
      (registered, saved): Promise<WaterPumpExecutionResult> => this.settleRegistered(stage, registered, saved));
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
