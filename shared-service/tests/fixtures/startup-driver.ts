import { createHash, randomUUID } from "node:crypto";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import type { StartupInspectionInput } from "../../src/application/actions/startup-inspection-context.js";
import type { StartupDriverOptions, StartupDriverRequest } from "../../src/application/tasks/actions/startup-driver-execution.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DeviceDescriptor, DevicePort } from "../../src/ports/device.js";
import { createStartupArmExecutorStore } from "./startup-arm-executor.js";
import { createStartupInspectionCommitInput, createStartupInspectionStore } from "./startup-inspection-commit.js";

export function startupDriverRequest(task: SimulationTaskEntity): StartupDriverRequest {
  return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: task.value.action_ids[0]!, action_index: 0,
      node_id: task.value.status === TaskStatus.Running && task.value.progress !== null ? task.value.progress.node_id : randomUUID() },
    correlation: { request_id: randomUUID() } };
}

export async function createStartupDriverArmStore(code = TerminalCode.Ok) {
  const env = await createStartupArmExecutorStore(code);
  const options: StartupDriverOptions = { ...env.options, next_id: randomUUID };
  return { ...env, options, request: startupDriverRequest(env.current().task) };
}

export async function createStartupDriverInspectionStore(input: StartupInspectionInput = createStartupInspectionCommitInput()) {
  const env = await createStartupInspectionStore(input), before = env.current();
  const policy = new JournalDevicePolicy({ writer: env.writer, service_instance_id: env.instance, now: () => before.now_ms + 1 });
  const submitted: DeviceDescriptor[] = [];
  const port: DevicePort = {
    submit(descriptor) { submitted.push(descriptor); throw new Error("Inspection-only fixture must not submit device commands."); },
    withdraw: () => WithdrawStatus.NotFound,
    synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }),
    snapshot: () => ({ communication_generation: before.device.value.communication_generation, system: null }),
    observe: () => () => {}, close: async () => {},
  };
  const snapshot = before.task.value.snapshot;
  const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  const options: StartupDriverOptions = { store: env.writer, device: port, recorder: policy, authorization: () => policy.authorization(),
    service_instance_id: env.instance, device_id: before.device.entity_id, now: () => before.now_ms + 10, next_id: randomUUID,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) } };
  return { ...env, policy, port, options, submitted, request: startupDriverRequest(before.task) };
}
