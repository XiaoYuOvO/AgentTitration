import { PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { CounterSource, CommunicationState } from "../../../contracts/src/device-results.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import type { ResourcePhysicalState } from "../../../contracts/src/simulation-device.js";
import type { ActionContext, ActionIdentity } from "../../src/application/actions/action-command.js";
import { createSimulationInventories } from "../../src/infrastructure/simulation/inventory-fixture.js";
import { createSimulationSnapshot } from "../../src/infrastructure/simulation/snapshot-fixture.js";

export const fixtureId = (id: number): string => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;
export const waitAction = { action: ActionType.Wait, seconds: 0.029 } as const;
export const waitIdentity: ActionIdentity<ActionType.Wait> = { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) };

export function createActionContext(now_ms = 1000, action_id = waitIdentity.action_id): ActionContext {
  const unobserved = { knowledge: PhysicalKnowledge.Unknown, value: null, basis: null, evidence_ids: [], device_state_version: 1,
    candidate: null, unknown_reason: PhysicalUnknownReason.Uninitialized } as const;
  const resource: ResourcePhysicalState = { resource_version: null, reference: unobserved, position: unobserved,
    board_position: unobserved, counter_source: CounterSource.Unknown, stopped: unobserved };
  const task_id = fixtureId(203), device_id = fixtureId(204);
  const timestamp = "1970-01-01T00:00:00.000Z";
  return {
    now_ms, facts: [], inventories: createSimulationInventories(fixtureId(205)),
    task: { entity_kind: EntityKind.Task, entity_id: task_id, version: 1, value: {
      schema_version: 1, task_id, mock: true, status: TaskStatus.Running, task_version: 1, plan_revision: 1, progress_seq: 0,
      plan: { move_list: [waitAction], initial_volumes_ml: {} }, snapshot: createSimulationSnapshot(),
      action_ids: [action_id], action_index: 0, progress: null, pause: null, inflight_unit: null, budgets: [],
      created_at: timestamp, updated_at: timestamp, started_at: timestamp, finished_at: null, cancel_intent: false,
    } },
    device: { entity_kind: EntityKind.Device, entity_id: device_id, version: 1, value: {
      schema_version: 1, mock: true, device_id, device_mode: DeviceMode.Simulated, hardware_verified: false,
      device_state_version: 1, protocol_state_version: null, platform_version: null, comm_state: CommunicationState.Unsynced,
      communication_generation: null, armed: unobserved, mode: null,
      resources: { X: resource, Y: resource, Z: resource, SYRINGE: resource, WATER: resource, UV: resource,
        CAMERA: resource, RACK: resource },
      capabilities: { X: unobserved, Y: unobserved, Z: unobserved, SYRINGE: unobserved, WATER: unobserved,
        UV: unobserved, CAMERA: unobserved, RACK: unobserved, PLATFORM: unobserved, VALVE: unobserved,
        PAR_MOVE_WATER: unobserved, PAR_SYRINGE_WATER: unobserved },
      liquid_path: { version: 1, knowledge: PhysicalKnowledge.Unknown, syringe_contents: unobserved,
        valve: { valve_version: null, output_us: unobserved }, last_source: null, last_completed_action: null,
        skip_basis: null, invalidated_by: null, evidence_ids: [] }, unresolved_effects: [],
    } },
  };
}
