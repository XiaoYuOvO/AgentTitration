import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { SendAuthorizationMode } from "../../../ports/device.js";
import { settledPumpControl } from "../core/dispense-driver.js";
import type { PumpControlOutcome } from "../core/dispense-driver.js";
import type { WaterPumpExecutionResult } from "../primitives/water-pump-execution.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { PauseReason, TaskStatus } from "../../../../../contracts/src/task-state.js";
import { RefillRequestPhase, RefillStage } from "../../../../../contracts/src/titration-progress.js";
import { immutableCopy } from "../../../domain/collections.js";
import { TransferPositionDecisionKind, TransferPositionError } from "../../actions/position-motion.js";
import { TitrationIntakeLiftContext } from "../../actions/titration-intake-lift.js";
import { TitrationSourcePositionContext } from "../../actions/titration-source-position.js";
import { TitrationTargetPositionContext } from "../../actions/titration-target-position.js";
import { TitrationDispenseValveExecutor } from "../primitives/valve-executors.js";
import { TitrationIntakeLiftExecutor } from "../primitives/position-executors.js";
import { TitrationIntakePumpExecutor } from "../primitives/intake-pump-executors.js";
import { TitrationIntakeValveExecutor } from "../primitives/valve-executors.js";
import { TitrationSourcePositionExecutor, TitrationSourcePositionQueryExecutor } from "../primitives/position-executors.js";
import { TitrationTargetPositionExecutor, TitrationTargetPositionQueryExecutor } from "../primitives/position-executors.js";
import type { PositionExecutionRequest } from "../primitives/position-execution.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code, WaterDispenseExecutionStatus as Status } from "../transfer/water-dispense-execution.js";
import type { WaterDispenseExecutorOptions, WaterDispenseFailureCode, WaterDispensePositionAnchor } from "../transfer/water-dispense-execution.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import type { PositionTransitionInput } from "../primitives/position-transition-support.js";

type RequestBase = Pick<PositionExecutionRequest<ActionType.Titrate>, "task_id" | "expected_task_version" | "identity" | "correlation">;
export type TitrationTransferRequest = RequestBase & Readonly<{ direction: TransferDirection; position_anchor: WaterDispensePositionAnchor }>;
export type TitrationTransferOptions = WaterDispenseExecutorOptions & Readonly<{ wait_for_control?: (task: SimulationTaskEntity) => Promise<void> }>;
export type TitrationTransferResult = Readonly<{ status: Status.Succeeded; task: SimulationTaskEntity; valve_operation_id: string }>
  | PumpControlOutcome | Readonly<{ status: Status.Rejected | Status.Blocked; code: WaterDispenseFailureCode }>;
type Step = Readonly<{ task_delta: number; device_delta: number; anchor: WaterDispensePositionAnchor | null; valve_operation_id?: string; control_receipt?: DurableReceipt }>;
type Failure = Readonly<{ code: WaterDispenseFailureCode }>;
type StepResult = Step | Failure;
type EffectResult = Readonly<{ status: string }> | Failure;
export class TitrationTransferInterrupted extends Error {}
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
function step(result: EffectResult, value: Step): StepResult { return "code" in result ? { code: result.code } : value; }
function context(options: WaterDispenseExecutorOptions, request: TitrationTransferRequest) {
  const task = options.store.readTask(request.task_id), device = options.store.readDevice(options.device_id);
  check(task !== null && device !== null && task.value.status === TaskStatus.Running && task.value.inflight_unit === null);
  const actionProgress = task.value.progress;
  check(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.pending_unit_id === null);
  check(actionProgress.action_id === request.identity.action_id && actionProgress.action_index === request.identity.action_index
    && actionProgress.vision_session_id === request.identity.vision_session_id);
  const transfer = actionProgress.transfer_progress;
  check(transfer !== null && transfer.direction === request.direction && transfer.node_id === request.identity.node_id && transfer.pending_unit_id === null);
  return { task, device, actionProgress, transfer, now_ms: options.now() };
}
type Context = ReturnType<typeof context>;
abstract class TransferExecutors {
  abstract position: Pick<TitrationSourcePositionExecutor, "execute" | "advance">;
  abstract query: Pick<TitrationSourcePositionQueryExecutor, "execute">;
  abstract valve: Pick<TitrationIntakeValveExecutor, "execute">;
  abstract locate(input: PositionTransitionInput): ReturnType<TitrationSourcePositionContext["decide"]>;
  abstract atDone(current: Context): boolean;
  pump(_request: PositionExecutionRequest<ActionType.Titrate>): Promise<WaterPumpExecutionResult | Failure> { return Promise.resolve({ code: Code.InvalidState }); }
}
class IntakeExecutors extends TransferExecutors {
  override readonly position;
  override readonly query;
  override readonly valve;
  readonly #pump: TitrationIntakePumpExecutor;
  readonly #lift: TitrationIntakeLiftExecutor;
  constructor(options: WaterDispenseExecutorOptions) {
    super();
    this.position = new TitrationSourcePositionExecutor(options);
    this.query = new TitrationSourcePositionQueryExecutor(options);
    this.valve = new TitrationIntakeValveExecutor(options);
    this.#pump = new TitrationIntakePumpExecutor(options);
    this.#lift = new TitrationIntakeLiftExecutor(options);
  }
  override locate(input: PositionTransitionInput) { return TitrationSourcePositionContext.create(input).decide(); }
  liftDecision(input: PositionTransitionInput) { return TitrationIntakeLiftContext.create(input).decide(); }
  liftExecutor() { return this.#lift; }
  override pump(request: PositionExecutionRequest<ActionType.Titrate>) { return this.#pump.execute(request); }
  override atDone(current: Context) { return TitrationIntakeLiftContext.createDone(current).preconditionFailure() === null; }
}
class TargetExecutors extends TransferExecutors {
  override readonly position;
  override readonly query;
  override readonly valve;
  constructor(options: WaterDispenseExecutorOptions) {
    super();
    this.position = new TitrationTargetPositionExecutor(options);
    this.query = new TitrationTargetPositionQueryExecutor(options);
    this.valve = new TitrationDispenseValveExecutor(options);
  }
  override locate(input: PositionTransitionInput) { return TitrationTargetPositionContext.create(input).decide(); }
  override atDone({ actionProgress }: Context) {
    return actionProgress.stage === TitrationStage.Vision || (actionProgress.stage === TitrationStage.Refill && actionProgress.refill_stage === RefillStage.Done
      && actionProgress.refill_request?.phase === RefillRequestPhase.Ready);
  }
}
class TransferRun {
  constructor(readonly options: WaterDispenseExecutorOptions, readonly request: TitrationTransferRequest, readonly actors: TransferExecutors) {}
  base(current: Context): RequestBase { return { ...this.request, expected_task_version: current.task.value.task_version }; }
  effect(current: Context): PositionExecutionRequest<ActionType.Titrate> {
    const id = this.options.next_id;
    return { ...this.base(current), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
  }
  async locate(current: Context, anchor: WaterDispensePositionAnchor | null): Promise<StepResult> {
    const decision = this.actors.locate(current);
    const id = this.options.next_id, operation_id = id(), commit_id = id(), next = { position_operation_id: operation_id, position_commit_id: commit_id };
    if (decision.kind === ActionDecisionKind.Pause) {
      if (decision.reason !== PauseReason.DeviceNotReady || anchor === null) return { code: decision.reason };
      const result = await this.actors.query.execute({ ...this.base(current), ...anchor, unit_id: id(), operation_id, commit_id });
      return step(result, { task_delta: 1, device_delta: 1, anchor: next });
    }
    if (decision.kind === TransferPositionDecisionKind.Advance) {
      const result = await this.actors.position.advance({ ...this.base(current), operation_id, commit_id });
      return step(result, { task_delta: 1, device_delta: 0, anchor: next });
    }
    const result = await this.actors.position.execute({ ...this.effect(current), execution_identity: { unit_id: id(), operation_id }, settle_commit_id: commit_id });
    return "code" in result ? result : { task_delta: 2, device_delta: 2, anchor: next, control_receipt: result.receipt };
  }
}
abstract class StageHandler { abstract run(driver: TransferRun, current: Context, anchor: WaterDispensePositionAnchor | null): Promise<StepResult>; }
class LocateStage extends StageHandler {
  override run(driver: TransferRun, current: Context, anchor: WaterDispensePositionAnchor | null) { return driver.locate(current, anchor); }
}
class IntakeLiftStage extends StageHandler {
  override async run(driver: TransferRun, current: Context): Promise<StepResult> {
    const actors = driver.actors;
    if (!(actors instanceof IntakeExecutors)) return { code: Code.InvalidState };
    const decision = actors.liftDecision(current);
    const request = driver.effect(current), position = actors.liftExecutor();
    if (decision.kind === ActionDecisionKind.Pause) return { code: decision.reason };
    if (decision.kind === ExecutionUnitKind.Device) {
      const result = await position.execute(request);
      return "code" in result ? result : { task_delta: 2, device_delta: 2, anchor: null, control_receipt: result.receipt };
    }
    return step(await position.advance({ ...driver.base(current), operation_id: request.execution_identity.operation_id, commit_id: request.settle_commit_id }),
      { task_delta: 1, device_delta: 0, anchor: null });
  }
}
class ValveStage extends StageHandler {
  override async run(driver: TransferRun, current: Context): Promise<StepResult> {
    const request = driver.effect(current);
    const result = await driver.actors.valve.execute(request);
    return "code" in result ? result : { task_delta: 2, device_delta: 2, anchor: null,
      valve_operation_id: request.execution_identity.operation_id, control_receipt: result.receipt };
  }
}
class PumpStage extends StageHandler {
  override async run(driver: TransferRun, current: Context): Promise<StepResult> {
    const result = await driver.actors.pump(driver.effect(current));
    return "code" in result ? result : { task_delta: 2, device_delta: 2, anchor: null, control_receipt: result.receipt };
  }
}
class DoneStage extends StageHandler {
  override async run(): Promise<StepResult> { return { code: Code.InvalidState }; }
}
const locate = new LocateStage();
const handlers: Readonly<Record<TransferStage, StageHandler>> = Object.freeze({
  [TransferStage.Lift]: locate, [TransferStage.Move]: locate, [TransferStage.Lower]: locate,
  [TransferStage.Valve]: new ValveStage(), [TransferStage.Pump]: new PumpStage(), [TransferStage.PostLift]: new IntakeLiftStage(), [TransferStage.Done]: new DoneStage(),
});
function advanced(before: Context, after: Context, result: Step): boolean {
  return after.task.version === before.task.version + result.task_delta && after.task.value.task_version === before.task.value.task_version + result.task_delta
    && after.device.version === before.device.version + result.device_delta;
}
export class TitrationTransferDriver {
  private readonly actors: Readonly<Record<TransferDirection, TransferExecutors>>;
  private active = false;
  constructor(private readonly options: TitrationTransferOptions) {
    this.actors = Object.freeze({ [TransferDirection.Aspirate]: new IntakeExecutors(options), [TransferDirection.Dispense]: new TargetExecutors(options) });
  }
  async execute(input: TitrationTransferRequest, mayResume?: () => boolean, stopped?: () => boolean): Promise<TitrationTransferResult> {
    if (this.active) return { status: Status.Rejected, code: Code.DriverBusy };
    const request = immutableCopy(input);
    this.active = true;
    try {
      const current = context(this.options, request);
      const actors = this.actors[request.direction];
      check(current.transfer.stage === TransferStage.Lift && current.task.value.task_version === request.expected_task_version && actors !== undefined);
      return await this.run(new TransferRun(this.options, request, actors), current, mayResume, stopped);
    } catch (error) {
      if (error instanceof TitrationTransferInterrupted) throw error;
      return error instanceof WaterDispenseError || error instanceof TransferPositionError ? { status: Status.Rejected, code: Code.InvalidState }
        : { status: Status.Blocked, code: Code.ExecutionFailed };
    } finally { this.active = false; }
  }
  private async run(driver: TransferRun, initial: Context, mayResume?: () => boolean, stopped?: () => boolean): Promise<TitrationTransferResult> {
    let current = initial, anchor: WaterDispensePositionAnchor | null = driver.request.position_anchor, valve_operation_id: string | undefined;
    while (current.transfer.stage !== TransferStage.Done) {
      if (stopped?.()) throw new TitrationTransferInterrupted();
      const result = await handlers[current.transfer.stage].run(driver, current, anchor);
      if ("code" in result) return { status: Status.Blocked, code: result.code };
      const control = result.control_receipt && this.options.wait_for_control
        ? await this.afterSettlement(current, result.control_receipt, this.options.wait_for_control, mayResume) : result.task_delta;
      if (typeof control !== "number") return control;
      const after = context(this.options, driver.request);
      if (!advanced(current, after, { ...result, task_delta: control })) return { status: Status.Blocked, code: Code.StateChanged };
      anchor = result.anchor;
      valve_operation_id = result.valve_operation_id ?? valve_operation_id;
      current = after;
    }
    check(valve_operation_id !== undefined && driver.actors.atDone(current));
    return { status: Status.Succeeded, task: current.task, valve_operation_id };
  }
  private async afterSettlement(current: Context, receipt: DurableReceipt, wait: NonNullable<TitrationTransferOptions["wait_for_control"]>, mayResume?: () => boolean) {
    const { store, device, authorization } = this.options;
    const checkReady = () => {
      const gate = authorization();
      check(gate.mode === SendAuthorizationMode.Normal && gate.storage_epoch === receipt.storage_epoch
        && device.snapshot().communication_generation === current.device.value.communication_generation);
    };
    const outcome = await settledPumpControl(id => store.readTask(id), checkReady, wait)(current.task, receipt);
    if (outcome === 4 && mayResume && !mayResume()) return { status: Status.Blocked, code: Code.StateChanged } as const;
    return outcome;
  }
}
