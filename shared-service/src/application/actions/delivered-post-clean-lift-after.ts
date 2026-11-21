import { isDeliveredCleanProgress } from "./delivered-clean-progress.js";
import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { ActionProgressSchema } from "../../../../contracts/src/action-progress.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requireDropwiseIntake as check } from "../tasks/transfer/dropwise-intake-context.js";
import type { CleanPositionInput } from "./clean-position.js";
import { DeliveredPostCleanContext } from "./delivered-post-clean-context.js";
import { PositionMotionContext, TransferPositionError } from "./position-motion.js";
import type { PositionMotionDecision } from "./position-motion.js";
import { isAxisAtPosition } from "./valve-context-support.js";
import { parallelPumpDependencyVersions } from "./water-transfer-dependencies.js";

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
  dependencies(device: SimulationDeviceEntity = this.device) { return parallelPumpDependencyVersions(device, this.progress.dependency_versions.sources); }
  private pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): Decision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  decide(): Decision {
    const contents = this.device.value.liquid_path.syringe_contents, pumps = [this.device.value.resources.SYRINGE, this.device.value.resources.WATER];
    if (contents.knowledge === StateCertainty.Unknown || this.device.value.unresolved_effects.length > 0
      || pumps.some(pump => pump.resource_version === null || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown)) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())
      || pumps.some(pump => pump.stopped.value !== true)) return this.pause(PauseReason.PreconditionFailed);
    let motion: PositionMotionContext;
    try { motion = PositionMotionContext.create(this.before.definition, { device: this.device, stage: TransferStage.PostLift,
      request: { kind: TransferLocationKind.Waste, waste_id: this.clean.waste_id }, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    if (!isAxisAtPosition(this.device, DeviceResource.X, motion.target.x_steps) || !isAxisAtPosition(this.device, DeviceResource.Y, motion.target.y_steps)) return this.pause(PauseReason.PreconditionFailed);
    const decision = motion.decide();
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const dependencies = this.dependencies(), checked = validProgress({ ...this.progress, node_index: this.progress.node_index + 1,
      dependency_versions: dependencies, clean_progress: { ...this.clean, stage: CleanStage.Done } });
    check(checked.valid && isDeliveredCleanProgress(checked.value));
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: checked.value });
  }
}
