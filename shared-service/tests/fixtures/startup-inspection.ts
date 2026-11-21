import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { DeviceResource, type ReferenceResource } from "../../../contracts/src/device.js";
import { PhysicalBasis, StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType, type Action } from "../../../contracts/src/plan.js";
import type { ResourcePhysicalState } from "../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { initialStartupProgress, type StartupInspectionInput } from "../../src/application/actions/startup-inspection-context.js";
import { buildResourceTaskAcceptance } from "../../src/application/tasks/core/task-acceptance.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "./action-context.js";

export const startupResources: readonly ReferenceResource[] = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z,
  DeviceResource.Syringe, DeviceResource.Water, DeviceResource.Uv, DeviceResource.Camera, DeviceResource.Rack];
export const startupNodeId = fixtureId(801);
export function startupKnown<T>(value: T) {
  return { knowledge: StateCertainty.Known, value, basis: PhysicalBasis.SimulationDeclared,
    evidence_ids: [fixtureId(802)], device_state_version: 1, candidate: null, unknown_reason: null } as const;
}
export function createStartupInspectionInput(
  following: readonly Action[] = [{ action: ActionType.Uv, volume_ml: 0.00875 }],
): StartupInspectionInput {
  const base = createActionContext(10000), task_id = base.task.entity_id;
  const move_list: Action[] = [{ action: ActionType.Start }, ...following];
  const accepted = buildResourceTaskAcceptance({ submitted_plan: { move_list, initial_volumes_ml: { "0": 0 } },
    snapshot: base.task.value.snapshot, resources: createEmptyTaskAcceptanceResources(), context: {
      task_id, action_ids: move_list.map((_, index) => fixtureId(810 + index)), commit_id: fixtureId(803), now_ms: base.now_ms,
      correlation: { task_id, operation_id: fixtureId(804) },
    } }).changes[0].replacement;
  const task: SimulationTaskEntity = { ...accepted, value: { ...accepted.value,
    status: TaskStatus.Running, started_at: accepted.value.updated_at } };
  const definition = ValidatedTaskDefinition.create(task);
  if (!definition) throw new Error("Startup fixed task required.");
  function resource(name: ReferenceResource): ResourcePhysicalState {
    return { ...base.device.value.resources[name], resource_version: startupResources.indexOf(name) + 2,
      reference: startupKnown(name === DeviceResource.Uv ? ReferenceKind.Home : ReferenceKind.Manual),
      position: startupKnown(0), board_position: startupKnown(0), counter_source: CounterSource.Command };
  }
  return { now_ms: base.now_ms, task: { ...task, value: { ...task.value, progress: initialStartupProgress(definition, startupNodeId) } },
    device: { ...base.device, value: { ...base.device.value, comm_state: CommunicationState.Synced,
      communication_generation: fixtureId(805), protocol_state_version: 3, platform_version: 4,
      board_enables: { B1: { generation: fixtureId(805), event_id: fixtureId(806) }, B2: { generation: fixtureId(805), event_id: fixtureId(807) } },
      mode: MotionMode.Idle, armed: startupKnown(true),
      resources: { X: resource(DeviceResource.X), Y: resource(DeviceResource.Y), Z: resource(DeviceResource.Z),
        SYRINGE: resource(DeviceResource.Syringe), WATER: resource(DeviceResource.Water), UV: resource(DeviceResource.Uv),
        CAMERA: resource(DeviceResource.Camera), RACK: resource(DeviceResource.Rack) },
      capabilities: { X: startupKnown(true), Y: startupKnown(true), Z: startupKnown(true), SYRINGE: startupKnown(true),
        WATER: startupKnown(true), UV: startupKnown(true), CAMERA: startupKnown(true), RACK: startupKnown(true),
        PLATFORM: startupKnown(true), VALVE: startupKnown(true), PAR_MOVE_WATER: startupKnown(true), PAR_SYRINGE_WATER: startupKnown(true) },
    } } };
}
