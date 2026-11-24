import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../../contracts/src/device.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase } from "../../../../../../contracts/src/simulation-commit.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { StandaloneCleanParallelContext } from "../../../actions/cleaning/index.js";
import { requirePump as check, PumpContextErrorCode as Code } from "../../../actions/transfer/index.js";
import {
  CleanParallelContext, cleanParallelTransition as transition, type CleanParallelInput, type CleanParallelUnit,
  type CleanParallelTransition, type CleanParallelFacts,
} from "../shared/index.js";
import {
  nextPumpVersion as next, reservedSyringeDevice, reservedPumpResource, updatedSyringeTask,
  type PumpDispatchBinding, type SyringeIntakeCurrent,
} from "../../primitives/index.js";

type Progress = StandaloneCleanParallelContext["progress"];
const validId = createValidator(Uuid);
const resources = Object.freeze([DeviceResource.Syringe, DeviceResource.Water] as const);

export class StandaloneCleanParallelReservation {
  private constructor(private readonly before: CleanParallelContext<StandaloneCleanParallelContext>, readonly unit: CleanParallelUnit<Progress>, readonly reservation: CleanParallelTransition) { Object.freeze(this); }
  readonly resources = resources;
  static create(input: CleanParallelInput): StandaloneCleanParallelReservation {
    const parent = StandaloneCleanParallelContext.create(input);
    check(!parent.syringeOnly);
    const context = CleanParallelContext.create(input, parent, parent.definition.snapshot.actions.standalone_clean), { before: { task, device, progress }, water_inventory: inventory } = context, identity = input.execution_identity;
    check(identity !== undefined && [identity.unit_id, identity.operation_id].every(id => validId(id).valid), Code.InvalidIdentity);
    const dependencies = context.dependencies(), nextProgress: Progress = { ...progress, node_index: next(progress.node_index), pending_unit_id: null,
      dependency_versions: dependencies, stage: CleanStage.PostLift };
    const unit = context.unit(identity, nextProgress, dependencies);
    const pending: Progress = { ...progress, dependency_versions: dependencies, pending_unit_id: unit.unit_id };
    const path = device.value.liquid_path; check(path.knowledge === StateCertainty.Known);
    const reserved = reservedSyringeDevice(device, path), reservedDevice = { ...reserved, value: { ...reserved.value,
      resources: { ...reserved.value.resources, WATER: reservedPumpResource(device.value.resources.WATER, reserved.value.device_state_version) } } };
    const reservedInventory = { ...inventory, version: next(inventory.version), value: { ...inventory.value, reserved: context.reserved_total } };
    return new StandaloneCleanParallelReservation(context, unit, transition(EffectCommitPhase.Reserve, unit, { task, device, inventory }, {
      task: updatedSyringeTask(task, pending, unit, input.now_ms), device: reservedDevice, inventory: reservedInventory }, []));
  }
  settle(current: SyringeIntakeCurrent, binding: PumpDispatchBinding, facts: CleanParallelFacts, commit_id: string): CleanParallelTransition {
    return this.before.settle(this, current, binding, facts, commit_id);
  }
}
