import { ActionDecisionKind } from "../../../../../../contracts/src/action-decision.js";
import { TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";
import type { DurableReceipt } from "../../../../../../contracts/src/journal.js";
import { PauseReason } from "../../../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind, isPositionStage } from "../../../actions/transfer/index.js";
import {
  WaterDispenseError, DispenseExecutionCode as Code, type DispenseExecutorOptions,
  type DispenseFailureCode, type DispensePositionAnchor,
} from "./dispense-execution.js";
import type { DispenseContext, DispenseExecutionRequest, DispenseExecutors, DispenseAction } from "./dispense-driver-scope.js";
import type { WaterPositionExecutionResult, WaterValveExecutionResult, WaterPumpExecutionResult } from "../../primitives/index.js";

export type DispenseStep = Readonly<{ done: true }>
  | Readonly<{ done: false; ok: false; code: DispenseFailureCode }>
  | Readonly<{ done: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: DispensePositionAnchor | null; settlement_receipt?: DurableReceipt }>;
export type DispenseServices<A extends DispenseAction> = DispenseExecutors<A> & Readonly<{ options: DispenseExecutorOptions;
  request: DispenseExecutionRequest<A>; anchor: DispensePositionAnchor | null }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult;
function failed(code: DispenseFailureCode): DispenseStep { return { done: false, ok: false, code }; }
function published(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: DispensePositionAnchor | null): DispenseStep {
  return "code" in result ? failed(result.code) : { done: false, ok: true, task_delta, device_delta, anchor };
}
function base<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>) {
  return { ...services.request, expected_task_version: context.task.value.task_version };
}
function effectRequest<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>) {
  const id = services.options.next_id;
  return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function position<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>) {
  const stage = context.transfer.stage; if (!isPositionStage(stage)) throw new WaterDispenseError(Code.InvalidState);
  return services.position[stage];
}
abstract class StageHandler { abstract run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep>; }
class PositionMotionHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
    const request = effectRequest(context, services);
    return settled(await position(context, services).execute(request),
      { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class PositionAdvanceHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await position(context, services).advance({ ...base(context, services), operation_id, commit_id }), 1, 0,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PositionPauseHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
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
  override run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
    return positionHandlers[context.positionDecision().kind].run(context, services);
  }
}
function settled(result: Result, anchor: DispensePositionAnchor | null = null): DispenseStep {
  return "code" in result ? failed(result.code)
    : { done: false, ok: true, task_delta: 2, device_delta: 2, anchor, settlement_receipt: result.receipt };
}
class ValveStageHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
    return settled(await services.valve.execute(effectRequest(context, services)));
  }
}
class PumpStageHandler extends StageHandler {
  override async run<A extends DispenseAction>(context: DispenseContext, services: DispenseServices<A>): Promise<DispenseStep> {
    return settled(await services.pump.execute(effectRequest(context, services)));
  }
}
class DoneStageHandler extends StageHandler {
  override async run(): Promise<DispenseStep> { return { done: true }; }
}
const positioning = new PositionStageHandler();
export const dispenseStages: Readonly<Record<TransferStage, StageHandler>> = Object.freeze({
  [TransferStage.Lift]: positioning, [TransferStage.Move]: positioning, [TransferStage.Lower]: positioning, [TransferStage.PostLift]: positioning,
  [TransferStage.Valve]: new ValveStageHandler(), [TransferStage.Pump]: new PumpStageHandler(), [TransferStage.Done]: new DoneStageHandler(),
});
