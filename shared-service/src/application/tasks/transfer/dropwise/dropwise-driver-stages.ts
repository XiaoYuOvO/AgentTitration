import { DropwiseStage } from "../../../../../../contracts/src/action-progress.js";
import { CleanStage, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { DropwiseExecutionStatus as Status, DropwiseExecutionCode as Code, DropwiseExecutionError, requireDropwiseExecution as check } from "./dropwise-execution.js";
import type { DropwiseExecutionResult } from "./dropwise-execution.js";
import type { DropwiseDriverContext } from "./dropwise-driver-context.js";
import type { DropwiseDriverRuntime, DropwiseDriverSession, DropwiseChildResult } from "./dropwise-driver-runtime.js";
import { prepareDropwiseInspectionCommit } from "./dropwise-inspection-commit.js";
import { prepareDropwiseIntakeCommit, prepareDropwiseTargetCommit, prepareDropwiseBatchFinishCommit, prepareDropwiseNextPortionCommit } from "./dropwise-lifecycle-draft.js";
import { completeDropwiseTaskCommit } from "./dropwise-completion.js";

type Outcome = Extract<DropwiseExecutionResult, { status: Status.Succeeded | Status.Waiting | Status.Paused | Status.BoundaryPaused | Status.Cancelled }>;
export type DropwiseDriverStep = Readonly<{ continue: true; context: DropwiseDriverContext }> | Readonly<{ continue: false; result: Outcome }>;
type Services = Readonly<{ runtime: DropwiseDriverRuntime; session: DropwiseDriverSession }>;
function next(context: DropwiseDriverContext): DropwiseDriverStep { return { continue: true, context }; }
function waiting(result: Extract<DropwiseChildResult, { waiting: true }>): DropwiseDriverStep {
  return { continue: false, result: { status: Status.Waiting, task: result.task, deadline_at: result.deadline_at, remaining_ms: result.remaining_ms } };
}
async function prepareTarget(context: DropwiseDriverContext, { runtime, session }: Services) {
  const draft = prepareDropwiseTargetCommit(runtime.input(context), { ...runtime.identity(session), transfer_node_id: runtime.options.next_id() });
  await runtime.publish(context, session, draft); return runtime.read(session);
}
abstract class Handler { abstract run(context: DropwiseDriverContext, services: Services): Promise<DropwiseDriverStep>; }
class InspectHandler extends Handler {
  override async run(context: DropwiseDriverContext, { runtime, session }: Services): Promise<DropwiseDriverStep> {
    const draft = prepareDropwiseInspectionCommit(runtime.input(context), { ...runtime.identity(session), pause_id: runtime.options.next_id() });
    const published = await runtime.publish(context, session, draft);
    return published.task.value.status === TaskStatus.Paused ? { continue: false, result: { status: Status.Paused, ...published } } : next(runtime.read(session));
  }
}
class SourceHandler extends Handler {
  override async run(context: DropwiseDriverContext, { runtime, session }: Services): Promise<DropwiseDriverStep> {
    const draft = prepareDropwiseIntakeCommit(runtime.input(context), { ...runtime.identity(session), transfer_node_id: runtime.options.next_id() });
    await runtime.publish(context, session, draft);
    const result = await runtime.child(runtime.read(session), session, runtime.intake);
    if ("control" in result) return { continue: false, result: result.control };
    check(!result.waiting);
    return next(result.context);
  }
}
class AspirateHandler extends Handler {
  override async run(context: DropwiseDriverContext, services: Services): Promise<DropwiseDriverStep> { return next(await prepareTarget(context, services)); }
}
class TargetHandler extends Handler {
  override async run(context: DropwiseDriverContext, services: Services): Promise<DropwiseDriverStep> {
    check(context.actionProgress !== null);
    const current = context.actionProgress.transfer_progress === null ? await prepareTarget(context, services) : context;
    const result = await services.runtime.child(current, services.session, services.runtime.dispense);
    if ("control" in result) return { continue: false, result: result.control };
    return result.waiting ? waiting(result) : next(result.context);
  }
}
class DispenseHandler extends Handler {
  override async run(context: DropwiseDriverContext, { runtime, session }: Services): Promise<DropwiseDriverStep> {
    let current = context;
    if (current.actionProgress?.transfer_progress?.stage === TransferStage.Pump) {
      const result = await runtime.child(current, session, runtime.dispense); if ("control" in result) return { continue: false, result: result.control };
      if (result.waiting) return waiting(result);
      current = result.context;
    }
    const transfer = current.actionProgress?.transfer_progress; check(transfer !== null && transfer !== undefined && transfer.stage === TransferStage.Done);
    const actionProgress = current.actionProgress; check(actionProgress !== null);
    const clean_node_id = current.postCleanCount > 0 && actionProgress.delivered_steps === actionProgress.total_steps ? runtime.options.next_id() : null;
    const draft = prepareDropwiseBatchFinishCommit(runtime.input(current), { ...runtime.identity(session), transfer_node_id: transfer.node_id, clean_node_id });
    const published = await runtime.publish(current, session, draft);
    return published.task.value.status === TaskStatus.Paused
      ? { continue: false, result: { status: Status.BoundaryPaused, task: published.task } } : next(runtime.read(session));
  }
}
class IntervalHandler extends Handler {
  override async run(context: DropwiseDriverContext, { runtime, session }: Services): Promise<DropwiseDriverStep> {
    await runtime.publish(context, session, prepareDropwiseNextPortionCommit(runtime.input(context), runtime.identity(session))); return next(runtime.read(session));
  }
}
class PostCleanHandler extends Handler {
  override async run(context: DropwiseDriverContext, { runtime, session }: Services): Promise<DropwiseDriverStep> {
    let current = context;
    if (current.postCleanCount > 0 && current.actionProgress?.clean_progress?.stage !== CleanStage.Done) {
      const result = await runtime.child(current, session, runtime.postClean, current.cleanRequest(session.request));
      if ("control" in result) return { continue: false, result: result.control };
      if (result.waiting) return waiting(result);
      current = result.context;
    }
    const draft = completeDropwiseTaskCommit(runtime.input(current), { ...runtime.identity(session), completion_event_id: runtime.options.next_id() });
    return { continue: false, result: { status: Status.Succeeded, ...await runtime.publish(current, session, draft) } };
  }
}
class DoneHandler extends Handler { override async run(): Promise<DropwiseDriverStep> { throw new DropwiseExecutionError(Code.InvalidState); } }
export const dropwiseDriverStages: Readonly<Record<DropwiseStage, Handler>> = Object.freeze({
  [DropwiseStage.Inspect]: new InspectHandler(), [DropwiseStage.Source]: new SourceHandler(), [DropwiseStage.Aspirate]: new AspirateHandler(), [DropwiseStage.Target]: new TargetHandler(),
  [DropwiseStage.Dispense]: new DispenseHandler(), [DropwiseStage.Interval]: new IntervalHandler(), [DropwiseStage.PostClean]: new PostCleanHandler(), [DropwiseStage.Done]: new DoneHandler(),
});
