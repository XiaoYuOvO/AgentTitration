import { CommunicationState, MotionMode } from "../../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import type { StartupInspectionInput } from "../../actions/startup-inspection-context.js";
import { requireStartupDriver as check } from "./startup-driver-execution.js";
import type { StartupDriverOptions, StartupDriverRequest } from "./startup-driver-execution.js";
import { StartupTaskContext } from "./startup-task-context.js";

const validDevice = createValidator(SimulationDeviceEntitySchema);
export class StartupDriverContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly device: SimulationDeviceEntity, readonly now_ms: number) { Object.freeze(this); }
  static read(options: StartupDriverOptions, request: StartupDriverRequest, fixed?: ValidatedTaskDefinition): StartupDriverContext {
    const task = options.store.readTask(request.task_id), device = options.store.readDevice(options.device_id);
    check(task !== null && device !== null && validDevice(device).valid); check(device.entity_id === device.value.device_id);
    const now_ms = options.now(), context = StartupTaskContext.create({ task, device, now_ms }, request.identity.node_id, fixed);
    check(request.identity.action_index === 0 && context.task.value.action_ids[0] === request.identity.action_id);
    return new StartupDriverContext(context.definition, context.task, immutableCopy(device), now_ms);
  }
  get input(): StartupInspectionInput { return { task: this.task, device: this.device, now_ms: this.now_ms }; }
  get needsArm(): boolean {
    const value = this.device.value;
    return value.comm_state === CommunicationState.Synced && value.communication_generation !== null && value.protocol_state_version !== null
      && value.mode === MotionMode.Unarmed && value.armed.knowledge === StateCertainty.Known && value.armed.value === false
      && value.unresolved_effects.length === 0;
  }
}
