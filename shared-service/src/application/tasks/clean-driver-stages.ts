import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { CleanStage } from "../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind } from "../actions/position-motion.js";
import { CleanWaitStatus } from "./clean-wait-executor.js";
import type { CleanWaitResult } from "./clean-wait-executor.js";
import type { WaterPositionExecutionResult } from "./water-position-execution.js";
import type { WaterValveExecutionResult } from "./water-valve-execution.js";
import type { WaterPumpExecutionResult } from "./water-pump-execution.js";
import type { WaterDispensePositionAnchor } from "./water-dispense-execution.js";
import type { CleanDriverContext, CleanDriverExecutors, CleanPositionStage } from "./clean-driver-scope.js";
import { requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverOptions, CleanDriverRequest, CleanDriverFailure } from "./clean-driver-execution.js";

export type CleanDriverStep = Readonly<{ done: true }>
  | Readonly<{ done: false; waiting: true; deadline_at: string; remaining_ms: number }>
  | Readonly<{ done: false; waiting: false; ok: false; code: CleanDriverFailure }>
  | Readonly<{ done: false; waiting: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: WaterDispensePositionAnchor | null }>;
export type CleanDriverServices = CleanDriverExecutors & Readonly<{ options: CleanDriverOptions; request: CleanDriverRequest; storage_epoch: number; anchor: WaterDispensePositionAnchor | null }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult | Exclude<CleanWaitResult, { status: CleanWaitStatus.Waiting }>;
function failed(code: CleanDriverFailure): CleanDriverStep { return { done: false, waiting: false, ok: false, code }; }
function published(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: WaterDispensePositionAnchor | null): CleanDriverStep {
  return "code" in result ? failed(result.code) : { done: false, waiting: false, ok: true, task_delta, device_delta, anchor };
}
function base(context: CleanDriverContext, services: CleanDriverServices) { return { ...services.request, expected_task_version: context.task.value.task_version }; }
function effect(context: CleanDriverContext, services: CleanDriverServices) {
  const id = services.options.next_id; return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function isPosition(stage: CleanStage): stage is CleanPositionStage { return stage === CleanStage.Inspect || stage === CleanStage.Lift || stage === CleanStage.Waste || stage === CleanStage.Lower || stage === CleanStage.LiftAfter; }
export abstract class CleanStageHandler { abstract run(context: CleanDriverContext, services: CleanDriverServices): Promise<CleanDriverStep>; }
class MotionHandler extends CleanStageHandler {
  override async run(context: CleanDriverContext, services: CleanDriverServices): Promise<CleanDriverStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const request = effect(context, services);
    return published(await services.position[stage].execute(request), 2, 2, { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class AdvanceHandler extends CleanStageHandler {
  override async run(context: CleanDriverContext, services: CleanDriverServices): Promise<CleanDriverStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await services.position[stage].advance({ ...base(context, services), operation_id, commit_id }), 1, 0, { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PauseHandler extends CleanStageHandler {
  override async run(context: CleanDriverContext, services: CleanDriverServices): Promise<CleanDriverStep> {
    const decision = context.positionDecision(); check(decision.kind === ActionDecisionKind.Pause);
    if (decision.reason !== PauseReason.DeviceNotReady || services.anchor === null || !context.canQueryPosition()) return failed(decision.reason);
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await services.query.execute({ ...base(context, services), ...services.anchor, unit_id: services.options.next_id(), operation_id, commit_id }), 1, 1,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
const positions: Readonly<Record<ReturnType<CleanDriverContext["positionDecision"]>["kind"], CleanStageHandler>> = Object.freeze({
  [ExecutionUnitKind.Device]: new MotionHandler(), [TransferPositionDecisionKind.Advance]: new AdvanceHandler(), [ActionDecisionKind.Pause]: new PauseHandler(),
});
export class CleanPositionStageHandler extends CleanStageHandler {
  override run(context: CleanDriverContext, services: CleanDriverServices) { return positions[context.positionDecision().kind].run(context, services); }
}
class IntakeValveHandler extends CleanStageHandler { override async run(context: CleanDriverContext, services: CleanDriverServices) { return published(await services.intakeValve.execute(effect(context, services)), 2, 2, null); } }
class IntakeHandler extends CleanStageHandler { override async run(context: CleanDriverContext, services: CleanDriverServices) { return published(await services.intake.execute(effect(context, services)), 2, 2, null); } }
class DispenseValveHandler extends CleanStageHandler { override async run(context: CleanDriverContext, services: CleanDriverServices) { return published(await services.dispenseValve.execute(effect(context, services)), 2, 2, null); } }
class ParallelHandler extends CleanStageHandler { override async run(context: CleanDriverContext, services: CleanDriverServices) { return published(await services.parallel.execute(effect(context, services)), 2, 2, null); } }
class WaitHandler extends CleanStageHandler {
  override async run(context: CleanDriverContext, services: CleanDriverServices): Promise<CleanDriverStep> {
    const result = await services.wait.execute({ ...base(context, services), operation_id: services.options.next_id(), commit_id: services.options.next_id() });
    return result.status === CleanWaitStatus.Waiting ? { done: false, waiting: true, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms } : published(result, 1, 0, services.anchor);
  }
}
class DoneHandler extends CleanStageHandler { override async run(): Promise<CleanDriverStep> { return { done: true }; } }
export function createCleanStages(lift: CleanStageHandler): Readonly<Record<CleanStage, CleanStageHandler>> {
  const positioning = new CleanPositionStageHandler();
  return Object.freeze({ [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
    [CleanStage.IntakeValve]: new IntakeValveHandler(), [CleanStage.Aspirate]: new IntakeHandler(), [CleanStage.Settle]: new WaitHandler(),
    [CleanStage.DispenseValve]: new DispenseValveHandler(), [CleanStage.ParallelDispense]: new ParallelHandler(), [CleanStage.LiftAfter]: lift, [CleanStage.Done]: new DoneHandler() });
}
