import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { CleanSkipBasisKind } from "../../../contracts/src/liquid-path.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanValveReservation } from "../../src/application/tasks/clean-valve-transition.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createCleanPositionContext } from "./clean-position.js";
import { createWaterValveObservation, waterValveBinding } from "./water-valve.js";
import { waterPumpBinding } from "./water-pump.js";

export function createCleanIntakeValveContext(): ActionContext {
  const base = createCleanPositionContext(CleanStage.IntakeValve), fixed = ValidatedTaskDefinition.create(base.task), parent = base.task.value.progress;
  if (!fixed || parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Pre-clean required.");
  const target = fixed.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: parent.clean_progress.waste_id });
  const at = (axis: typeof base.device.value.resources.Z, value: number) => {
    if (axis.position.knowledge !== PhysicalKnowledge.Known || axis.board_position.knowledge !== PhysicalKnowledge.Known) throw new Error("Known axis required.");
    return { ...axis, position: { ...axis.position, value }, board_position: { ...axis.board_position, value } };
  };
  const resources = base.device.value.resources, path = base.device.value.liquid_path;
  if (path.knowledge !== PhysicalKnowledge.Known) throw new Error("Known path required.");
  const device: ActionContext["device"] = { ...base.device, value: { ...base.device.value,
    liquid_path: { ...path, last_source: { source_id: fixtureId(42), batch_id: fixtureId(52), layout_id: fixed.snapshot.layout.layout_id, layout_version: fixed.snapshot.layout.version },
      last_completed_action: { action: ActionType.Add, action_id: fixtureId(2999), event_id: fixtureId(205) },
      skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, evidence_ids: [fixtureId(205)], source_id: fixtureId(42), batch_id: fixtureId(52), action: ActionType.Add } },
    capabilities: { ...base.device.value.capabilities, VALVE: base.device.value.capabilities.X, SYRINGE: base.device.value.capabilities.X },
    resources: { ...resources, X: at(resources.X, target.x_steps), Y: at(resources.Y, target.y_steps), Z: at(resources.Z, target.z_steps), SYRINGE: at(resources.X, 0) } } };
  return { ...base, device, task: { ...base.task, value: { ...base.task.value, progress: { ...parent, dependency_versions: intakeDependencyVersions(device, []) } } } };
}
export function createCleanIntakePumpContext(): ActionContext {
  const input = createCleanIntakeValveContext(), valve = CleanValveReservation.create(input), changes = valve.reservation.changes;
  const settled = valve.settle({ task: changes[0].replacement, device: changes[1].replacement, now_ms: 1500 }, waterValveBinding, createWaterValveObservation(valve), fixtureId(3000));
  return { ...input, task: settled.changes[0].replacement, device: settled.changes[1].replacement, now_ms: 2000,
    execution_identity: { unit_id: waterPumpBinding.unit_id, operation_id: waterPumpBinding.operation_id, pause_id: fixtureId(3001) } };
}
