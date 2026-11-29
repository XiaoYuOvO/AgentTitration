import { StandaloneCleanRoute } from "../../../../../../contracts/src/simulation-snapshot.js";
import type { AddPreCleanCycleDraft, AddPostCleanCycleDraft } from "../../../../../../contracts/src/add-lifecycle-commit.js";
import type { DropwisePostCleanCycleDraft } from "../../../../../../contracts/src/dropwise-lifecycle-commit.js";
import type { TitrationCleanCycleDraft } from "../../../../../../contracts/src/titration-lifecycle-commit.js";
import type { SimulationCleanCycleDraft } from "../../../../../../contracts/src/simulation-commit.js";
import { WriteStatus, type Correlation } from "../../../../../../contracts/src/journal.js";
import type { CleanCycleInput } from "./clean-cycle-context.js";
import { ActionDecisionKind } from "../../../../../../contracts/src/action-decision.js";
import { residuePassSteps, CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";
import type { ActionType } from "../../../../../../contracts/src/plan.js";
import { PauseReason } from "../../../../../../contracts/src/task-state.js";
import { TransferPositionDecisionKind } from "../../../actions/transfer/index.js";
import { CleanWaitStatus } from "./clean-wait-executor.js";
import type { CleanWaitResult } from "./clean-wait-executor.js";
import type { WaterPositionExecutionResult, WaterValveExecutionResult, WaterPumpExecutionResult } from "../../primitives/index.js";
import type { PositionAnchor } from "../../primitives/index.js";
import type { CleanDriverContext, CleanDriverExecutors, CleanPositionStage } from "./clean-driver-scope.js";
import { CleanDriverCode as Code, requireCleanDriver as check } from "./clean-driver-execution.js";
import type { CleanDriverAction, CleanDriverOptions, CleanDriverRequest, CleanDriverFailure } from "./clean-driver-execution.js";

export type CleanDriverStep = Readonly<{ done: true }>
  | Readonly<{ done: false; waiting: true; deadline_at: string; remaining_ms: number }>
  | Readonly<{ done: false; waiting: false; ok: false; code: CleanDriverFailure }>
  | Readonly<{ done: false; waiting: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 1 | 2; anchor: PositionAnchor | null }>;
export type CleanDriverServices<A extends CleanDriverAction = ActionType.Add> = CleanDriverExecutors<A> & Readonly<{ options: CleanDriverOptions; request: CleanDriverRequest<A>; storage_epoch: number; anchor: PositionAnchor | null }>;
type Result = WaterPositionExecutionResult | WaterValveExecutionResult | WaterPumpExecutionResult | Exclude<CleanWaitResult, { status: CleanWaitStatus.Waiting }>;
function failed(code: CleanDriverFailure): CleanDriverStep { return { done: false, waiting: false, ok: false, code }; }
function published(result: Result, task_delta: 1 | 2, device_delta: 0 | 1 | 2, anchor: PositionAnchor | null): CleanDriverStep {
  return "code" in result ? failed(result.code) : { done: false, waiting: false, ok: true, task_delta, device_delta, anchor };
}
function base<A extends CleanDriverAction>(context: CleanDriverContext<A>, services: CleanDriverServices<A>) { return { ...services.request, expected_task_version: context.task.value.task_version }; }
function effect<A extends CleanDriverAction>(context: CleanDriverContext<A>, services: CleanDriverServices<A>) {
  const id = services.options.next_id; return { ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() }, reserve_commit_id: id(), settle_commit_id: id() };
}
function isPosition(stage: CleanStage): stage is CleanPositionStage { return stage === CleanStage.Inspect || stage === CleanStage.Lift || stage === CleanStage.Waste || stage === CleanStage.Lower || stage === CleanStage.PostLift; }
export abstract class CleanStageHandler<A extends CleanDriverAction = ActionType.Add> { abstract run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep>; }
class MotionHandler<A extends CleanDriverAction> extends CleanStageHandler<A> {
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const request = effect(context, services);
    return published(await services.position[stage].execute(request), 2, 2, { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id });
  }
}
class AdvanceHandler<A extends CleanDriverAction> extends CleanStageHandler<A> {
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep> {
    const stage = context.clean.stage; check(isPosition(stage)); const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await services.position[stage].advance({ ...base(context, services), operation_id, commit_id }), 1, 0, { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
class PauseHandler<A extends CleanDriverAction> extends CleanStageHandler<A> {
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep> {
    const decision = context.positionDecision(); check(decision.kind === ActionDecisionKind.Pause);
    if (decision.reason !== PauseReason.DeviceNotReady || services.anchor === null || !context.canQueryPosition()) return failed(decision.reason);
    const operation_id = services.options.next_id(), commit_id = services.options.next_id();
    return published(await services.query.execute({ ...base(context, services), ...services.anchor, unit_id: services.options.next_id(), operation_id, commit_id }), 1, 1,
      { position_operation_id: operation_id, position_commit_id: commit_id });
  }
}
export class CleanPositionStageHandler<A extends CleanDriverAction = ActionType.Add> extends CleanStageHandler<A> {
  private readonly positions: Readonly<Record<ReturnType<CleanDriverContext<A>["positionDecision"]>["kind"], CleanStageHandler<A>>> = Object.freeze({
    [ExecutionUnitKind.Device]: new MotionHandler<A>(), [TransferPositionDecisionKind.Advance]: new AdvanceHandler<A>(), [ActionDecisionKind.Pause]: new PauseHandler<A>(),
  });
  override run(context: CleanDriverContext<A>, services: CleanDriverServices<A>) { return this.positions[context.positionDecision().kind].run(context, services); }
}
class IntakeValveHandler<A extends CleanDriverAction> extends CleanStageHandler<A> { override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>) { return published(await services.intakeValve.execute(effect(context, services)), 2, 2, null); } }
class IntakeHandler<A extends CleanDriverAction> extends CleanStageHandler<A> { override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>) { return published(await services.intake.execute(effect(context, services)), 2, 2, null); } }
class DispenseValveHandler<A extends CleanDriverAction> extends CleanStageHandler<A> { override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>) { return published(await services.dispenseValve.execute(effect(context, services)), 2, 2, null); } }
class DispenseHandler<A extends CleanDriverAction> extends CleanStageHandler<A> {
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>) {
    const config = context.definition.snapshot.actions;
    const route = context.clean.strategy === CleanStrategy.Standalone ? config.standalone_clean_route : config.attached_clean_route;
    const executor = route === StandaloneCleanRoute.SyringeOnly || residuePassSteps(context.clean) ? services.singleDispense : services.parallel;
    return published(await executor.execute(effect(context, services)), 2, 2, null);
  }
}
class WaitHandler<A extends CleanDriverAction> extends CleanStageHandler<A> {
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep> {
    const result = await services.wait.execute({ ...base(context, services), operation_id: services.options.next_id(), commit_id: services.options.next_id() });
    return result.status === CleanWaitStatus.Waiting ? { done: false, waiting: true, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms } : published(result, 1, 0, services.anchor);
  }
}
class DoneHandler<A extends CleanDriverAction> extends CleanStageHandler<A> { override async run(): Promise<CleanDriverStep> { return { done: true }; } }
export function createCleanStages<A extends CleanDriverAction = ActionType.Add>(lift: CleanStageHandler<A>): Readonly<Record<CleanStage, CleanStageHandler<A>>> {
  const positioning = new CleanPositionStageHandler<A>();
  return Object.freeze({ [CleanStage.Inspect]: positioning, [CleanStage.Lift]: positioning, [CleanStage.Waste]: positioning, [CleanStage.Lower]: positioning,
    [CleanStage.IntakeValve]: new IntakeValveHandler<A>(), [CleanStage.Aspirate]: new IntakeHandler<A>(), [CleanStage.Settle]: new WaitHandler<A>(),
    [CleanStage.DispenseValve]: new DispenseValveHandler<A>(), [CleanStage.ParallelDispense]: new DispenseHandler<A>(), [CleanStage.PostLift]: lift, [CleanStage.Done]: new DoneHandler<A>() });
}

type CycleDraft = AddPreCleanCycleDraft | AddPostCleanCycleDraft | DropwisePostCleanCycleDraft | TitrationCleanCycleDraft | SimulationCleanCycleDraft
  | import("../../../../../../contracts/src/water-lifecycle-commit.js").WaterContinuePreCleanDraft;
type CycleIdentity = Readonly<{ commit_id: string; operation_id: string; parent_node_id: string; clean_node_id: string; correlation: Correlation }>;

export class CleanCycleLiftHandler<A extends CleanDriverAction = ActionType.Add> extends CleanPositionStageHandler<A> {
  constructor(private readonly prepare: (input: CleanCycleInput, identity: CycleIdentity) => CycleDraft) { super(); }
  override async run(context: CleanDriverContext<A>, services: CleanDriverServices<A>): Promise<CleanDriverStep> {
    if (context.clean.cycle_index + 1 === context.clean.cycle_count) return super.run(context, services);
    const { options, request } = services;
    const inventory = options.store.readInventory(context.definition.snapshot.bindings.syringe_clean);
    check(inventory !== null);
    const input = { task: context.task, device: context.device, inventories: [inventory], now_ms: options.now() };
    const id = options.next_id;
    const draft = this.prepare(input, { commit_id: id(), operation_id: id(), parent_node_id: context.progress.node_id,
      clean_node_id: context.clean.node_id, correlation: request.correlation });
    const result = await options.store.commit(draft);
    check(result.status === WriteStatus.Durable || (result.status === WriteStatus.AlreadyCommitted && result.commit_id === draft.commit_id), Code.CycleNotDurable);
    check(result.receipt.storage_epoch === services.storage_epoch, Code.StorageEpochChanged);
    return { done: false, waiting: false, ok: true, task_delta: 1, device_delta: 0, anchor: null };
  }
}
