import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import type { DependencyVersions, TransferPositionRequest, TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import type { LiquidPath } from "../../../../contracts/src/liquid-path.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../contracts/src/simulation-task.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import type { ValidationResult } from "../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError, type PositionMotionDecision } from "./position-motion.js";
import { nextTransferPosition } from "./transfer-position.js";
import { intakeDependencyVersions } from "./water-transfer-dependencies.js";

type ActiveProgress = Readonly<{ node_index: number; dependency_versions: DependencyVersions; transfer_progress: TransferProgress | null }>;
type Decision<P> = PositionMotionDecision & Readonly<{ next_progress: P }>;
export abstract class TransferPositionContextBase<P extends ActiveProgress> {
  protected constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly device: SimulationDeviceEntity, readonly progress: P, readonly transfer: TransferProgress) {}
  abstract get request(): TransferPositionRequest;
  abstract preconditionFailure(): Decision<P> | null;
  dependencies(device = this.device) { return intakeDependencyVersions(device, this.progress.dependency_versions.sources); }
  protected pause(reason: PauseReason.DeviceUnknown | PauseReason.DeviceNotReady | PauseReason.PreconditionFailed): Decision<P> {
    const state = reason === PauseReason.DeviceUnknown ? { reason, locked: true } as const : { reason, locked: false } as const;
    return Object.freeze({ kind: ActionDecisionKind.Pause, next_progress: this.progress, ...state });
  }
  protected advancePosition(transfer_progress: TransferProgress, dependency_versions: DependencyVersions): P {
    const node_index = this.progress.node_index + 1;
    if (!Number.isSafeInteger(node_index)) throw new TransferPositionError();
    return { ...this.progress, node_index, dependency_versions, transfer_progress };
  }
  protected checkSourceDevice(contentsMatch: (path: Extract<LiquidPath, { knowledge: StateCertainty.Known }>) => boolean): Decision<P> | null {
    const { liquid_path, resources, unresolved_effects } = this.device.value;
    const pump = resources.SYRINGE;
    if (liquid_path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown
      || pump.stopped.knowledge === StateCertainty.Unknown || unresolved_effects.length > 0) return this.pause(PauseReason.DeviceUnknown);
    if (!contentsMatch(liquid_path) || !sameValue(this.progress.dependency_versions, this.dependencies())) return this.pause(PauseReason.PreconditionFailed);
    return this.sourcePumpReady() ? null : this.pause(PauseReason.DeviceNotReady);
  }
  private sourcePumpReady(): boolean {
    const { liquid_path, resources, capabilities } = this.device.value;
    const pump = resources.SYRINGE, capability = capabilities.SYRINGE;
    return pump.resource_version !== null && liquid_path.valve.valve_version !== null && pump.stopped.value === true
      && pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None
      && capability.knowledge === StateCertainty.Known && capability.value && this.definition.snapshot.resource_profiles.SYRINGE.capabilities.motion;
  }
  protected checkPostLiftDevice() {
    const { liquid_path, resources, unresolved_effects } = this.device.value;
    const pump = resources.SYRINGE;
    if (liquid_path.knowledge === StateCertainty.Unknown || pump.position.knowledge === StateCertainty.Unknown
      || pump.stopped.knowledge === StateCertainty.Unknown || unresolved_effects.length > 0) {
      return { failure: this.pause(PauseReason.DeviceUnknown) };
    }
    if (pump.resource_version === null) return { failure: this.pause(PauseReason.DeviceNotReady) };
    if (!pump.stopped.value || !sameValue(this.progress.dependency_versions, this.dependencies())) {
      return { failure: this.pause(PauseReason.PreconditionFailed) };
    }
    return { failure: null, contents: liquid_path.syringe_contents.value };
  }
  protected decidePosition(validateProgress?: (progress: P) => ValidationResult<{ completed: boolean }>): Decision<P> {
    const failure = this.preconditionFailure();
    if (failure !== null) return failure;
    let decision;
    try {
      decision = nextTransferPosition(this.definition, { device: this.device, progress: this.transfer,
        request: this.request, expected_dependencies: null });
    } catch (cause) {
      if (cause instanceof TransferPositionError) return this.pause(PauseReason.PreconditionFailed);
      throw cause;
    }
    if (decision.kind === ActionDecisionKind.Pause) return this.pause(decision.reason);
    const dependencies = this.dependencies();
    const next_progress = this.advancePosition(decision.next_progress, dependencies);
    if (validateProgress) {
      const checked = validateProgress(next_progress);
      if (!checked.valid || checked.value.completed) throw new TransferPositionError();
    }
    return immutableCopy({ ...decision, dependency_versions: dependencies, next_progress });
  }
}
