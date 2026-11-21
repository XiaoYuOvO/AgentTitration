import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind } from "../../actions/transfer-position.js";
import { isPositionStage } from "../../actions/position-motion.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import type { WaterDispenseExecutorOptions, WaterDispenseFailureCode, WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { DispenseContext, DispenseExecutionRequest, DispenseExecutors } from "../core/dispense-driver-scope.js";
import type { DispenseAction } from "../core/dispense-driver-scope.js";
import type { WaterPositionExecutionResult } from "../primitives/water-position-execution.js";
import type { WaterValveExecutionResult } from "../primitives/water-valve-execution.js";
import type { WaterPumpExecutionResult } from "../primitives/water-pump-execution.js";

export type WaterDispenseStep = Readonly<{ done: true }>
  | Readonly<{ done: false; ok: false; code: WaterDispenseFailureCode }>
  | Readonly<{ done: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: WaterDispensePositionAnchor | null; settlement_receipt?: DurableReceipt }>;
export type WaterDispenseServices<A extends DispenseAction> = DispenseExecutors<A> & Readonly<{ options: WaterDispenseExecutorOptions;
  request: DispenseExecutionRequest<A>; anchor: WaterDispensePositionAnchor | null }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult;
function failed(code: WaterDispenseFailureCode): WaterDispenseStep { return { done: false, ok: false, code }; }
function published(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: WaterDispensePositionAnchor | null): WaterDispenseStep {
  return "code" in result ? failed(result.code) : { done: false, ok: true, task_delta, device_delta, anchor };
}
function base<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>) {
  return { ...services.request, expected_task_version: context.task.value.task_version };
}
function effectRequest<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>) {
  const id = services.options.next_id;
  return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function position<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>) {
  const stage = context.transfer.stage; if (!isPositionStage(stage)) throw new WaterDispenseError(Code.InvalidState);
  return services.position[stage];
}
abstract class StageHandler { abstract run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep>; }
class PositionMotionHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    const request = effectRequest(context, services);
    return settled(await position(context, services).execute(request),
      { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class PositionAdvanceHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await position(context, services).advance({ ...base(context, services), operation_id, commit_id }), 1, 0,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PositionPauseHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    const decision = context.positionDecision();
    if (decision.kind !== ActionDecisionKind.Pause) return failed(Code.InvalidState);
    if (decision.reason !== PauseReason.DeviceNotReady || services.anchor === null || !context.canQueryPosition()) return failed(decision.reason);
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    const result = await services.query.execute({ ...base(context, services), ...services.anchor, unit_id: services.options.next_id(), operation_id, commit_id });
    return published(result, 1, 1, { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
const positionHandlers: Readonly<Record<ReturnType<DispenseContext["positionDecision"]>["kind"], StageHandler>> = Object.freeze({
  [ExecutionUnitKind.Device]: new PositionMotionHandler(), [TransferPositionDecisionKind.Advance]: new PositionAdvanceHandler(),
  [ActionDecisionKind.Pause]: new PositionPauseHandler(),
});
class PositionStageHandler extends StageHandler {
  override run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    return positionHandlers[context.positionDecision().kind].run(context, services);
  }
}
function settled(result: Result, anchor: WaterDispensePositionAnchor | null = null): WaterDispenseStep {
  return "code" in result ? failed(result.code)
    : { done: false, ok: true, task_delta: 2, device_delta: 2, anchor, settlement_receipt: result.receipt };
}
class ValveStageHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    return settled(await services.valve.execute(effectRequest(context, services)));
  }
}
class PumpStageHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: WaterDispenseServices<A>): Promise<WaterDispenseStep> {
    return settled(await services.pump.execute(effectRequest(context, services)));
  }
}
class DoneStageHandler extends StageHandler {
  override async run(): Promise<WaterDispenseStep> { return { done: true }; }
}
const positioning = new PositionStageHandler();
export const waterDispenseStages: Readonly<Record<TransferStage, StageHandler>> = Object.freeze({
  [TransferStage.Lift]: positioning, [TransferStage.Move]: positioning, [TransferStage.Lower]: positioning, [TransferStage.LiftAfter]: positioning,
  [TransferStage.Valve]: new ValveStageHandler(), [TransferStage.Pump]: new PumpStageHandler(), [TransferStage.Done]: new DoneStageHandler(),
});
