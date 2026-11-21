import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import { requireShakeDriver as check } from "./shake-driver-execution.js";
import type { ShakeDriverOptions, ShakeDriverRequest, ShakeDriverFailure } from "./shake-driver-execution.js";
import type { ShakeDriverContext } from "./shake-driver-context.js";
import type { ShakePositionExecutor } from "../primitives/position-executors.js";
import type { WaterPositionExecutionResult } from "../primitives/water-position-execution.js";

export type ShakeDriverStep = Readonly<{ done: true }>
  | Readonly<{ done: false; waiting: true; deadline_at: string; remaining_ms: number }>
  | Readonly<{ done: false; waiting: false; ok: false; code: ShakeDriverFailure }>
  | Readonly<{ done: false; waiting: false; ok: true; task_delta: 1 | 2; device_delta: 0 | 2 }>;
export type ShakeDriverServices = Readonly<{ options: ShakeDriverOptions; request: ShakeDriverRequest;
  executor: Pick<ShakePositionExecutor, "execute" | "advance"> }>;
function published(result: WaterPositionExecutionResult, task_delta: 1 | 2, device_delta: 0 | 2): ShakeDriverStep {
  return "code" in result ? { done: false, waiting: false, ok: false, code: result.code }
    : { done: false, waiting: false, ok: true, task_delta, device_delta };
}
function base(context: ShakeDriverContext, services: ShakeDriverServices) { return { ...services.request, expected_task_version: context.task.value.task_version }; }
abstract class ShakeStageHandler { abstract run(context: ShakeDriverContext, services: ShakeDriverServices): Promise<ShakeDriverStep>; }
class MotionHandler extends ShakeStageHandler {
  override async run(context: ShakeDriverContext, services: ShakeDriverServices): Promise<ShakeDriverStep> {
    const id = services.options.next_id;
    return published(await services.executor.execute({ ...base(context, services), execution_identity: { unit_id: id(), operation_id: id() },
      reserve_commit_id: id(), settle_commit_id: id() }), 2, 2);
  }
}
class DwellHandler extends ShakeStageHandler {
  override async run(context: ShakeDriverContext, services: ShakeDriverServices): Promise<ShakeDriverStep> {
    const deadline_at = context.progress.deadline_at; check(deadline_at !== null);
    const remaining_ms = Date.parse(deadline_at) - context.now_ms;
    if (remaining_ms > 0) return { done: false, waiting: true, deadline_at, remaining_ms };
    return published(await services.executor.advance({ ...base(context, services), operation_id: services.options.next_id(), commit_id: services.options.next_id() }), 1, 0);
  }
}
class DoneHandler extends ShakeStageHandler { override async run(): Promise<ShakeDriverStep> { return { done: true }; } }
const motion = new MotionHandler();
export const shakeDriverStages: Readonly<Record<ShakeStage, ShakeStageHandler>> = Object.freeze({
  [ShakeStage.Inspect]: motion, [ShakeStage.Outward]: motion, [ShakeStage.Dwell]: new DwellHandler(),
  [ShakeStage.Return]: motion, [ShakeStage.Done]: new DoneHandler(),
});
