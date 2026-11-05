import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind } from "../actions/transfer-position.js";
import { WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import type { WaterDispenseExecutionRequest, WaterDispenseExecutorOptions, WaterDispenseFailureCode, WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { WaterDispenseContext } from "./water-dispense-context.js";
import type { WaterPositionExecutor } from "./water-position-executor.js";
import type { WaterPositionExecutionResult } from "./water-position-execution.js";
import type { WaterPositionQueryExecutor } from "./water-position-query-executor.js";
import { WaterPositionQueryContext } from "./water-position-query.js";
import { WaterPositionError } from "./water-position-transition.js";
import type { WaterValveExecutor } from "./water-valve-executor.js";
import type { WaterValveExecutionResult } from "./water-valve-execution.js";
import type { WaterPumpExecutor } from "./water-pump-executor.js";
import type { WaterPumpExecutionResult } from "./water-pump-execution.js";

export type WaterDispenseStep = Readonly<{ done: true }>
  | Readonly<{ done: false; ok: false; code: WaterDispenseFailureCode }>
  | Readonly<{ done: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: WaterDispensePositionAnchor | null }>;
export type WaterDispenseServices = Readonly<{ options: WaterDispenseExecutorOptions; request: WaterDispenseExecutionRequest;
  position: WaterPositionExecutor; query: WaterPositionQueryExecutor; valve: WaterValveExecutor; pump: WaterPumpExecutor; anchor: WaterDispensePositionAnchor | null }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult;
function failed(code: WaterDispenseFailureCode): WaterDispenseStep { return { done: false, ok: false, code }; }
function published(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: WaterDispensePositionAnchor | null): WaterDispenseStep {
  return "code" in result ? failed(result.code) : { done: false, ok: true, task_delta, device_delta, anchor };
}
function base(context: WaterDispenseContext, services: WaterDispenseServices) {
  return { ...services.request, expected_task_version: context.task.value.task_version };
}
function effectRequest(context: WaterDispenseContext, services: WaterDispenseServices) {
  const id = services.options.next_id;
  return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
abstract class StageHandler { abstract run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep>; }
class PositionMotionHandler extends StageHandler {
  override async run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    const request = effectRequest(context, services);
    return published(await services.position.execute(request), 2, 2,
      { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class PositionAdvanceHandler extends StageHandler {
  override async run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await services.position.advance({ ...base(context, services), operation_id, commit_id }), 1, 0,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PositionPauseHandler extends StageHandler {
  override async run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    const decision = context.positionDecision();
    if (decision.kind !== ActionDecisionKind.Pause) return failed(Code.InvalidState);
    if (decision.reason !== PauseReason.DeviceNotReady || services.anchor === null) return failed(decision.reason);
    try { WaterPositionQueryContext.create(context); }
    catch (error) { if (error instanceof WaterPositionError) return failed(decision.reason); throw error; }
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    const result = await services.query.execute({ ...base(context, services), ...services.anchor, unit_id: services.options.next_id(), operation_id, commit_id });
    return published(result, 1, 1, { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
const positionHandlers: Readonly<Record<ReturnType<WaterDispenseContext["positionDecision"]>["kind"], StageHandler>> = Object.freeze({
  [ExecutionUnitKind.Device]: new PositionMotionHandler(), [TransferPositionDecisionKind.Advance]: new PositionAdvanceHandler(),
  [ActionDecisionKind.Pause]: new PositionPauseHandler(),
});
class PositionStageHandler extends StageHandler {
  override run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    return positionHandlers[context.positionDecision().kind].run(context, services);
  }
}
class ValveStageHandler extends StageHandler {
  override async run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    return published(await services.valve.execute(effectRequest(context, services)), 2, 2, null);
  }
}
class PumpStageHandler extends StageHandler {
  override async run(context: WaterDispenseContext, services: WaterDispenseServices): Promise<WaterDispenseStep> {
    return published(await services.pump.execute(effectRequest(context, services)), 2, 2, null);
  }
}
class DoneStageHandler extends StageHandler {
  override async run(): Promise<WaterDispenseStep> { return { done: true }; }
}
const position = new PositionStageHandler();
export const waterDispenseStages: Readonly<Record<TransferStage, StageHandler>> = Object.freeze({
  [TransferStage.Lift]: position, [TransferStage.Move]: position, [TransferStage.Lower]: position, [TransferStage.LiftAfter]: position,
  [TransferStage.Valve]: new ValveStageHandler(), [TransferStage.Pump]: new PumpStageHandler(), [TransferStage.Done]: new DoneStageHandler(),
});
