import { createHash, randomUUID } from "node:crypto";
import { Effect, EvidenceBasis, TerminalCode } from "../../../contracts/src/device-results.js";
import type { NativeResult } from "../../../contracts/src/device-results.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { ObservationKind, WriteStatus } from "../../../contracts/src/journal.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { StartupArmExecutionRequest, StartupArmExecutorOptions } from "../../src/application/tasks/actions/startup-arm-execution.js";
import { encodeFrame } from "../../src/infrastructure/device/framing.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { DeviceTicketStatus, FrameKind, SynchronizationStatus, WithdrawStatus } from "../../src/ports/device.js";
import type { DeviceDescriptor, DeviceEvidence, DevicePort } from "../../src/ports/device.js";
import { armObservation, createArmStateStore } from "./arm-state-commit.js";

export function startupArmRequest(task: SimulationTaskEntity): StartupArmExecutionRequest {
  return { task_id: task.entity_id, expected_task_version: task.value.task_version,
    identity: { action_id: task.value.action_ids[0]!, action_index: 0, node_id: randomUUID() }, arm_node_id: randomUUID(),
    execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
}
export async function createStartupArmExecutorStore(code = TerminalCode.Ok) {
  const env = await createArmStateStore(), before = env.current(), registry = createNativeCommandRegistry();
  const policy = new JournalDevicePolicy({ writer: env.writer, service_instance_id: env.instance, now: () => before.now_ms + 1 });
  const listeners = new Set<(evidence: DeviceEvidence) => void>(), submitted: DeviceDescriptor[] = [], observed: DeviceEvidence[] = [];
  let generation = before.device.value.communication_generation;
  if (generation === null) throw new Error("Startup ARM generation required.");
  const port: DevicePort = {
    submit(descriptor) {
      submitted.push(descriptor);
      const currentGeneration = generation!, { correlation, ...description } = descriptor;
      const registered = policy.beforeSend({ ...description, communication_generation: currentGeneration, pico_request_id: 7,
        frame: Buffer.from(encodeFrame({ kind: FrameKind.Q, id: 7, code: descriptor.command.operation,
          data: registry.encode(descriptor.command) }, 4096)).toString("ascii") }, correlation).then(saved => saved.status === WriteStatus.Durable
        ? { status: DeviceTicketStatus.Registered, operation_id: descriptor.operation_id, communication_generation: currentGeneration, pico_request_id: 7 } as const
        : { status: DeviceTicketStatus.NotSubmitted, operation_id: descriptor.operation_id, communication_generation: currentGeneration, pico_request_id: 7, code: "send_failed" } as const);
      const terminal = registered.then(result => {
        if (result.status !== DeviceTicketStatus.Registered) return result;
        if (descriptor.command.operation !== NativeOperation.Arm) throw new Error("Startup fixture requires ARM.");
        const original = armObservation(descriptor.command.params.state_version + 1).result;
        let native: NativeResult = original;
        if (code === TerminalCode.Unknown) native = { ...original, result_code: TerminalCode.Unknown, effect: Effect.Unknown, basis: EvidenceBasis.Unknown };
        if (code === TerminalCode.Rejected) native = { operation: NativeOperation.Arm, result_code: TerminalCode.Rejected,
          effect: Effect.None, basis: EvidenceBasis.Software, reason: "STALE_STATE" };
        const evidence: DeviceEvidence = { operation_id: descriptor.operation_id, communication_generation: currentGeneration,
          originating_communication_generation: currentGeneration, pico_request_id: 7, observed_at: new Date(before.now_ms + 1).toISOString(),
          observation: { kind: ObservationKind.Terminal, result: native } };
        observed.push(evidence);
        for (const listener of listeners) listener(evidence);
        return { status: DeviceTicketStatus.Terminal, operation_id: descriptor.operation_id,
          communication_generation: currentGeneration, pico_request_id: 7, result: native } as const;
      });
      return { ticket_id: descriptor.unit_id!, operation_id: descriptor.operation_id, registered, terminal };
    },
    withdraw: () => WithdrawStatus.NotFound, synchronize: async () => ({ status: SynchronizationStatus.Failed, code: "unused" }),
    snapshot: () => ({ communication_generation: generation, system: null }),
    observe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, close: async () => { listeners.clear(); },
  };
  const snapshot = before.task.value.snapshot, hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
  const options: StartupArmExecutorOptions = { store: env.writer, device: port, recorder: policy, authorization: () => policy.authorization(),
    service_instance_id: env.instance, device_id: before.device.entity_id,
    snapshot_refs: { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) }, now: () => before.now_ms + 10 };
  return { ...env, policy, port, options, submitted, observed, listeners, request: startupArmRequest(before.task),
    changeGeneration: () => { generation = randomUUID(); } };
}
export type StartupArmExecutorStore = Awaited<ReturnType<typeof createStartupArmExecutorStore>>;
export function startupArmGate() {
  let release = () => {};
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
