import { AddStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { AddExecutionStatus as Status, AddExecutionCode as Code, AddExecutionError, requireAddExecution as check } from "./add-execution.js";
import type { AddExecutionResult } from "./add-execution.js";
import type { AddDriverContext } from "./add-driver-context.js";
import type { AddDriverRuntime, AddDriverSession, AddChildResult } from "./add-driver-runtime.js";
import { prepareAddInspectionCommit } from "./add-inspection-commit.js";
import { prepareAddIntakeCommit, prepareAddTargetCommit, prepareAddBatchFinishCommit } from "./add-lifecycle-draft.js";
import { completeAddTaskCommit } from "./add-completion.js";

type Outcome = Extract<AddExecutionResult, { status: Status.Succeeded | Status.Waiting | Status.Paused | Status.BoundaryPaused | Status.Cancelled }>;
export type AddDriverStep = Readonly<{ continue: true; context: AddDriverContext }> | Readonly<{ continue: false; result: Outcome }>;
export type AddDriverServices = Readonly<{ runtime: AddDriverRuntime; session: AddDriverSession }>;
function next(context: AddDriverContext): AddDriverStep { return { continue: true, context }; }
function waiting(result: Extract<AddChildResult, { waiting: true }>): AddDriverStep {
  return { continue: false, result: { status: Status.Waiting, task: result.task, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms } };
}
abstract class Handler { abstract run(context: AddDriverContext, services: AddDriverServices): Promise<AddDriverStep>; }
class InspectHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const id = runtime.options.next_id, draft = prepareAddInspectionCommit(runtime.input(context), { ...runtime.identity(session), clean_node_id: id(), pause_id: id() });
    const published = await runtime.publish(context, session, draft);
    return published.task.value.status === TaskStatus.Paused ? { continue: false, result: { status: Status.Paused, ...published } } : next(runtime.read(session));
  }
}
class PreCleanHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const result = await runtime.child(context, session, runtime.pre);
    if ("control" in result) return { continue: false, result: result.control };
    return result.waiting ? waiting(result) : next(await runtime.advance(result.context, session));
  }
}
class SourceHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const draft = prepareAddIntakeCommit(runtime.input(context), { ...runtime.identity(session), transfer_node_id: runtime.options.next_id() });
    await runtime.publish(context, session, draft);
    const result = await runtime.pumpChild(runtime.read(session), session, runtime.intake);
    if ("control" in result) return { continue: false, result: result.control };
    check(!result.waiting, Code.InvalidState);
    return next(result.context);
  }
}
class AspirateHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const draft = prepareAddTargetCommit(runtime.input(context), { ...runtime.identity(session), transfer_node_id: runtime.options.next_id() });
    await runtime.publish(context, session, draft); return next(runtime.read(session));
  }
}
class TargetHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const result = await runtime.pumpChild(context, session, runtime.dispense);
    if ("control" in result) return { continue: false, result: result.control };
    check(!result.waiting, Code.InvalidState);
    return next(result.context);
  }
}
class DispenseHandler extends Handler {
  override async run(context: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    const actionProgress = context.actionProgress, action = context.definition.plan.move_list[session.request.identity.action_index];
    check(actionProgress?.transfer_progress !== null && actionProgress?.transfer_progress !== undefined);
    check(action?.action === ActionType.Add);
    const draft = prepareAddBatchFinishCommit(runtime.input(context), { ...runtime.identity(session), transfer_node_id: actionProgress.transfer_progress.node_id,
      clean_node_id: actionProgress.delivered_steps !== actionProgress.total_steps || action.post_clean_count === 0 ? null : runtime.options.next_id() });
    await runtime.publish(context, session, draft); return next(runtime.read(session));
  }
}
class PostCleanHandler extends Handler {
  override async run(initial: AddDriverContext, { runtime, session }: AddDriverServices): Promise<AddDriverStep> {
    let context = initial; check(context.actionProgress !== null);
    if (context.actionProgress.clean_progress !== null && context.actionProgress.clean_progress.stage !== CleanStage.Done) {
      const result = await runtime.child(context, session, runtime.post);
      if ("control" in result) return { continue: false, result: result.control };
      if (result.waiting) return waiting(result);
      context = result.context;
    }
    const draft = completeAddTaskCommit(runtime.input(context), { ...runtime.identity(session), completion_event_id: runtime.options.next_id() });
    return { continue: false, result: { status: Status.Succeeded, ...await runtime.publish(context, session, draft) } };
  }
}
class DoneHandler extends Handler { override async run(): Promise<AddDriverStep> { throw new AddExecutionError(Code.InvalidState); } }
export const addDriverStages: Readonly<Record<AddStage, Handler>> = Object.freeze({
  [AddStage.Inspect]: new InspectHandler(), [AddStage.PreClean]: new PreCleanHandler(), [AddStage.Source]: new SourceHandler(), [AddStage.Aspirate]: new AspirateHandler(),
  [AddStage.Target]: new TargetHandler(), [AddStage.Dispense]: new DispenseHandler(), [AddStage.PostClean]: new PostCleanHandler(), [AddStage.Done]: new DoneHandler(),
});
