import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { CleanStage, TransferLocationKind, TransferStage } from "../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { cleanLiftSourcesMatch } from "./clean-position.js";
import { PositionMotionContext, TransferPositionError } from "./position-motion.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "./standalone-clean-context.js";
import type { StandaloneCleanInput } from "./standalone-clean-context.js";
import type { StandaloneCleanPositionDecision } from "./standalone-clean-position.js";
import { parallelPumpDependencyVersions } from "./water-transfer-dependencies.js";

export class StandaloneCleanLiftAfterContext {
  private constructor(private readonly base: StandaloneCleanContext) { Object.freeze(this); }
  get task() { return this.base.task; }
  get device() { return this.base.device; }
  get progress() { return this.base.progress; }
  static create(input: StandaloneCleanInput, fixed?: ValidatedTaskDefinition): StandaloneCleanLiftAfterContext {
    return this.fromParent(StandaloneCleanContext.create(input, fixed));
  }
  static fromParent(context: StandaloneCleanContext): StandaloneCleanLiftAfterContext {
    const progress = context.progress;
    check(progress.stage === CleanStage.LiftAfter && progress.deadline_at === null && progress.cycle_index + 1 === progress.cycle_count);
    return new StandaloneCleanLiftAfterContext(context);
  }
  dependencies(device: SimulationDeviceEntity = this.device) { return parallelPumpDependencyVersions(device, this.progress.dependency_versions.sources); }
  private pause(reason: PauseReason.DeviceNotReady | PauseReason.PreconditionFailed | PauseReason.DeviceUnknown): StandaloneCleanPositionDecision {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  decide(): StandaloneCleanPositionDecision {
    const contents = this.device.value.liquid_path.syringe_contents, pumps = [this.device.value.resources.SYRINGE, this.device.value.resources.WATER];
    if (contents.knowledge === StateCertainty.Unknown || this.device.value.unresolved_effects.length > 0
      || pumps.some(pump => pump.resource_version === null || pump.position.knowledge === StateCertainty.Unknown || pump.stopped.knowledge === StateCertainty.Unknown)) return this.pause(PauseReason.DeviceUnknown);
    if (BigInt(contents.value.volume_nl.numerator) > 0n || !sameValue(this.progress.dependency_versions, this.dependencies())
      || !cleanLiftSourcesMatch(this.base) || pumps.some(pump => pump.stopped.value !== true)) return this.pause(PauseReason.PreconditionFailed);
    let motion: PositionMotionContext;
    try { motion = PositionMotionContext.create(this.base.definition, { device: this.device, stage: TransferStage.LiftAfter,
      request: { kind: TransferLocationKind.Waste, waste_id: this.progress.waste_id }, expected_dependencies: null }); }
    catch (error) { if (error instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed); throw error; }
    const decision = motion.decide();
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const dependencies = this.dependencies();
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress: { ...this.progress,
      node_index: this.progress.node_index + 1, stage: CleanStage.Done, dependency_versions: dependencies } });
  }
}
