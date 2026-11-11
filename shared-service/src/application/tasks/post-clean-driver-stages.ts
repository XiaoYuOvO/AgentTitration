import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import type { ActionType } from "../../../../contracts/src/plan.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind } from "../actions/position-motion.js";
import type { PositionExecutor } from "./position-executor.js";
import type { PostCleanPositionQueryExecutor } from "./post-clean-position-executor.js";
import type { PostCleanIntakeValveExecutor } from "./post-clean-intake-valve-executor.js";
import type { PostCleanDispenseValveExecutor } from "./post-clean-dispense-valve-executor.js";
import type { PostCleanIntakePumpExecutor } from "./post-clean-intake-pump-executor.js";
import type { PostCleanParallelPumpExecutor } from "./post-clean-parallel-pump-executor.js";
import type { PostCleanWaitExecutor } from "./post-clean-wait-executor.js";
import { CleanWaitStatus } from "./clean-wait-executor.js";
import type { CleanWaitResult } from "./clean-wait-executor.js";
import type { WaterPositionExecutionResult } from "./water-position-execution.js";
import type { WaterValveExecutionResult } from "./water-valve-execution.js";
import type { WaterPumpExecutionResult } from "./water-pump-execution.js";
import type { WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { PostCleanDriverContext } from "./post-clean-driver-context.js";
import { requirePostCleanDriver as check } from "./post-clean-driver-execution.js";
import type { PostCleanDriverOptions, PostCleanDriverRequest, PostCleanDriverFailure } from "./post-clean-driver-execution.js";

export type PostCleanPositionStage = CleanStage.Inspect | CleanStage.Lift | CleanStage.Waste | CleanStage.Lower | CleanStage.LiftAfter;
export type PostCleanStep = Readonly<{ done: true }>
  | Readonly<{ done: false; waiting: true; deadline_at: string; remaining_ms: number }>
  | Readonly<{ done: false; waiting: false; ok: false; code: PostCleanDriverFailure }>
  | Readonly<{ done: false; waiting: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: WaterDispensePositionAnchor | null }>;
export type PostCleanServices = Readonly<{ options: PostCleanDriverOptions; request: PostCleanDriverRequest; anchor: WaterDispensePositionAnchor | null;
  position: Readonly<Record<PostCleanPositionStage, Pick<PositionExecutor<ActionType.Add>, "execute" | "advance">>>;
  query: PostCleanPositionQueryExecutor; intakeValve: PostCleanIntakeValveExecutor; dispenseValve: PostCleanDispenseValveExecutor;
  intake: PostCleanIntakePumpExecutor; parallel: PostCleanParallelPumpExecutor; wait: PostCleanWaitExecutor; cycle: (context: PostCleanDriverContext) => Promise<PostCleanStep> }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult | Exclude<CleanWaitResult, { status: CleanWaitStatus.Waiting }>;
function failed(code: PostCleanDriverFailure): PostCleanStep { return { done: false, waiting: false, ok: false, code }; }
export function cleanPublished(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: WaterDispensePositionAnchor | null): PostCleanStep {
  return "code" in result ? failed(result.code) : { done: false, waiting: false, ok: true, task_delta, device_delta, anchor };
}
function base(context: PostCleanDriverContext, services: PostCleanServices) { return { ...services.request, expected_task_version: context.task.value.task_version }; }
function effect(context: PostCleanDriverContext, services: PostCleanServices) {
  const id = services.options.next_id; return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function isPosition(stage: CleanStage): stage is PostCleanPositionStage { return stage === CleanStage.Inspect || stage === CleanStage.Lift || stage === CleanStage.Waste || stage === CleanStage.Lower || stage === CleanStage.LiftAfter; }
abstract class Handler { abstract run(context: PostCleanDriverContext, services: PostCleanServices): Promise<PostCleanStep>; }
class MotionHandler extends Handler {
  override async run(context: PostCleanDriverContext, services: PostCleanServices): Promise<PostCleanStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const request = effect(context, services);
    return cleanPublished(await services.position[stage].execute(request), 2, 2, { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class AdvanceHandler extends Handler {
  override async run(context: PostCleanDriverContext, services: PostCleanServices): Promise<PostCleanStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return cleanPublished(await services.position[stage].advance({ ...base(context, services), operation_id, commit_id }), 1, 0, { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PauseHandler extends Handler {
  override async run(context: PostCleanDriverContext, services: PostCleanServices): Promise<PostCleanStep> {
    const decision = context.positionDecision(); check(decision.kind === ActionDecisionKind.Pause);
    if (decision.reason !== PauseReason.DeviceNotReady || services.anchor === null || !context.canQueryPosition()) return failed(decision.reason);
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return cleanPublished(await services.query.execute({ ...base(context, services), ...services.anchor, unit_id: services.options.next_id(), operation_id, commit_id }), 1, 1,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
const positions: Readonly<Record<ReturnType<PostCleanDriverContext["positionDecision"]>["kind"], Handler>> = Object.freeze({
  [ExecutionUnitKind.Device]: new MotionHandler(), [TransferPositionDecisionKind.Advance]: new AdvanceHandler(), [ActionDecisionKind.Pause]: new PauseHandler(),
});
class PositionHandler extends Handler {
  override run(context: PostCleanDriverContext, services: PostCleanServices) { return positions[context.positionDecision().kind].run(context, services); }
}
class IntakeValveHandler extends Handler { override async run(context: PostCleanDriverContext, services: PostCleanServices) { return cleanPublished(await services.intakeValve.execute(effect(context, services)), 2, 2, null); } }
class IntakeHandler extends Handler { override async run(context: PostCleanDriverContext, services: PostCleanServices) { return cleanPublished(await services.intake.execute(effect(context, services)), 2, 2, null); } }
class DispenseValveHandler extends Handler { override async run(context: PostCleanDriverContext, services: PostCleanServices) { return cleanPublished(await services.dispenseValve.execute(effect(context, services)), 2, 2, null); } }
class ParallelHandler extends Handler { override async run(context: PostCleanDriverContext, services: PostCleanServices) { return cleanPublished(await services.parallel.execute(effect(context, services)), 2, 2, null); } }
class WaitHandler extends Handler {
  override async run(context: PostCleanDriverContext, services: PostCleanServices): Promise<PostCleanStep> {
    const result = await services.wait.execute({ ...base(context, services), operation_id: services.options.next_id(), commit_id: services.options.next_id() });
    return result.status === CleanWaitStatus.Waiting ? { done: false, waiting: true, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms } : cleanPublished(result, 1, 0, services.anchor);
  }
}
class LiftHandler extends PositionHandler {
  override run(context: PostCleanDriverContext, services: PostCleanServices) { return context.needsCycle ? services.cycle(context) : super.run(context, services); }
}
class DoneHandler extends Handler { override async run(): Promise<PostCleanStep> { return { done: true }; } }
const positioning = new PositionHandler();
export const postCleanStages: Readonly<Record<CleanStage, Handler>> = Object.freeze({
  [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
  [CleanStage.IntakeValve]: new IntakeValveHandler(), [CleanStage.Aspirate]: new IntakeHandler(), [CleanStage.Settle]: new WaitHandler(),
  [CleanStage.DispenseValve]: new DispenseValveHandler(), [CleanStage.ParallelDispense]: new ParallelHandler(), [CleanStage.LiftAfter]: new LiftHandler(), [CleanStage.Done]: new DoneHandler(),
});
