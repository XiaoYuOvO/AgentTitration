import { isDeliveredCleanProgress } from "./delivered-clean-progress.js";
import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { ActionProgressSchema } from "../../../../../contracts/src/action-progress.js";
import { residuePassSteps, CleanStage, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { requireDropwiseIntake as check } from "../dropwise/index.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DeliveredPostCleanContext } from "./delivered-post-clean-context.js";
import { decideCleanMotion, knownCleanLiftState } from "./clean-position-motion.js";
import { type PositionMotionDecision, isAxisAtPosition, intakeDependencyVersions, parallelPumpDependencyVersions } from "../transfer/index.js";

type Decision = PositionMotionDecision & Readonly<{ next_progress: DeliveredPostCleanContext["progress"] }>;
const validProgress = createValidator(ActionProgressSchema);
export class DeliveredPostCleanPostLiftContext {
  private constructor(private readonly before: Pick<DeliveredPostCleanContext, "definition" | "task" | "device" | "progress" | "clean">) { Object.freeze(this); }
  get task() { return this.before.task; }
  get device() { return this.before.device; }
  get progress() { return this.before.progress; }
  get clean() { return this.before.clean; }
  static create(input: CleanPositionInput, fixed?: ValidatedTaskDefinition): DeliveredPostCleanPostLiftContext {
    return this.fromParent(DeliveredPostCleanContext.createPostLift(input, fixed));
  }
  static fromParent(context: Pick<DeliveredPostCleanContext, "definition" | "task" | "device" | "progress" | "clean">): DeliveredPostCleanPostLiftContext {
    check(context.clean.stage === CleanStage.PostLift && context.clean.cycle_index + 1 === context.clean.cycle_count);
    return new DeliveredPostCleanPostLiftContext(context);
  }
  dependencies(device: SimulationDeviceEntity = this.device) { return ((this.before.definition.attachedSyringeOnly || !!residuePassSteps(this.clean)) ? intakeDependencyVersions : parallelPumpDependencyVersions)(device, this.progress.dependency_versions.sources); }
  private pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): Decision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  decide(): Decision {
    const state = knownCleanLiftState(this.device, (this.before.definition.attachedSyringeOnly || !!residuePassSteps(this.clean)));
    if (state === null) return this.pause(PauseReason.DeviceUnknown);
    const { contents, pumps } = state;
    if (BigInt(contents.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())
      || pumps.some(pump => pump.stopped.value !== true)) return this.pause(PauseReason.PreconditionFailed);
    const request = { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id } as const;
    const decision = decideCleanMotion(this.before, TransferStage.PostLift, request, target =>
      isAxisAtPosition(this.device, DeviceResource.X, target.x_steps) && isAxisAtPosition(this.device, DeviceResource.Y, target.y_steps));
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const dependencies = this.dependencies(), checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1,
      dependency_versions: dependencies, clean_progress: { ...this.clean, stage: CleanStage.Done } });
    check(checked.valid && isDeliveredCleanProgress(checked.value));
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
}
