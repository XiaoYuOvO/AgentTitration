import { createHash, randomUUID } from "node:crypto";
import { ShakeStage } from "../../../contracts/src/action-progress.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { TerminalCode } from "../../../contracts/src/device-results.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import type { NativeCommandDescription } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { ShakePositionExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { createDevicePort } from "../../src/infrastructure/device/at1-device-port.js";
import { JournalDevicePolicy } from "../../src/infrastructure/device/journal-device-policy.js";
import { createNativeCommandRegistry } from "../../src/infrastructure/device/parallel-command.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { AuthoritativeJournalStore } from "../../src/infrastructure/persistence/journal-writer.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import { createSimulatedByteTransport } from "../../src/infrastructure/simulation/simulated-byte-transport.js";
import { DeviceTicketStatus, SynchronizationStatus } from "../../src/ports/device.js";
import { MemoryJournalFiles } from "./journal-files.js";
import { createShakePositionContext } from "./shake-position.js";
import { fixtureId } from "./action-context.js";
import { waterPositionBinding } from "./water-position.js";
import { seedWaterPosition } from "./water-position-store.js";

export const shakeSegment = fixtureId(12100);
const hash = (input: object) => createHash("sha256").update(canonicalJson(input)).digest("hex");
export async function shakeRuntime(timeout_ms = 60000, dwell_ms = 25, next_wait = false, accepted_only = false) {
  const files = new MemoryJournalFiles(), writer = new AuthoritativeJournalStore({ files, handle: files.handle, codec: createSimulationJournalCodec(),
    initial_offset: 0, last_durable_boundary: null, storage_epoch: 1, service_instance_id: waterPositionBinding.service_instance_id,
    segment_id: shakeSegment, enable_simulation_commits: true });
  const policy = new JournalDevicePolicy({ writer, service_instance_id: waterPositionBinding.service_instance_id });
  const port = createDevicePort({ registry: createNativeCommandRegistry(), policy, ack_timeout_ms: 2000,
    transport: createSimulatedByteTransport({ worker_entry: new URL("../../../dist/shared-service/src/infrastructure/simulation/simulated-pico-worker.js", import.meta.url), operation_delay_ms: 20 }) });
  try {
    const base = createShakePositionContext(), { content_hash: _hash, ...content } = base.task.value.snapshot;
    const next = { ...content, actions: { ...content.actions, shake: { ...content.actions.shake, dwell_ms } },
      resource_profiles: { ...content.resource_profiles, RACK: { ...content.resource_profiles.RACK, operation_timeout_ms: timeout_ms } } };
    const snapshot = { ...next, content_hash: hash(next) }, snapshot_refs = { config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations) };
    async function command(command: NativeCommandDescription) {
      const operation_id = randomUUID(), correlation = { operation_id }, ticket = port.submit({ operation_id, unit_id: null, command, correlation,
        resources: [], member_effects: [], snapshot_refs, reservation_commit_ids: [], target_operation_id: null });
      const registered = await ticket.registered;
      if (registered.status !== DeviceTicketStatus.Registered) throw new Error("Management registration unavailable.");
      if ((await policy.recordRegistered(registered, correlation)).status !== WriteStatus.Durable) throw new Error("Durable registration required.");
      const terminal = await ticket.terminal;
      if (terminal.status !== DeviceTicketStatus.Terminal || terminal.result.result_code !== TerminalCode.Ok) throw new Error("Management terminal unavailable.");
      return terminal.result;
    }
    const sync = await port.synchronize();
    if (sync.status !== SynchronizationStatus.Synchronized) throw new Error("Synchronized fixture required.");
    await command({ operation: NativeOperation.Reference, params: { resource: DeviceResource.Rack, position_steps: 200, resource_version: 1 } });
    const system = await command({ operation: NativeOperation.State, params: { resource: DeviceResource.System } });
    if (system.operation !== NativeOperation.State || !("state_version" in system.payload)) throw new Error("SYSTEM required.");
    const armed = await command({ operation: NativeOperation.Arm, params: { state_version: system.payload.state_version, profile_version: 1 } });
    if (armed.operation !== NativeOperation.Arm) throw new Error("ARM required.");
    const rack = base.device.value.resources.RACK;
    const input = await seedWaterPosition(writer, { ...base, task: { ...base.task, value: { ...base.task.value, snapshot,
      plan: next_wait ? { ...base.task.value.plan, move_list: [...base.task.value.plan.move_list, { action: ActionType.Wait, seconds: 0.029 } as const] } : base.task.value.plan,
      action_ids: next_wait ? [...base.task.value.action_ids, fixtureId(14001)] : base.task.value.action_ids } },
      device: { ...base.device, value: { ...base.device.value, communication_generation: sync.communication_generation,
        protocol_state_version: armed.payload.state_version, resources: { ...base.device.value.resources, RACK: { ...rack, board_position: { ...rack.board_position, value: 0 } } } } } }, false, accepted_only);
    let clock = 1500;
    const options = { store: writer, device: port, recorder: policy, authorization: () => policy.authorization(),
      service_instance_id: waterPositionBinding.service_instance_id, device_id: input.device.entity_id, snapshot_refs, now: () => clock };
    const actor = new ShakePositionExecutor(options);
    return { files, writer, port, policy, actor, input, options, command, setClock: (now: number) => { clock = now; } };
  } catch (error) { await port.close(); throw error; }
}
export async function finishShakeMotion(env: Awaited<ReturnType<typeof shakeRuntime>>) {
  for (;;) {
    const task = env.writer.readTask(env.input.task.entity_id)!, progress = task.value.progress;
    if (progress?.action !== ActionType.Shake) throw new Error("Shake required.");
    if (progress.completed) return task;
    const base = { task_id: task.entity_id, expected_task_version: task.value.task_version,
      identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.node_id }, correlation: {} };
    const dwell = progress.stage === ShakeStage.Dwell;
    if (dwell) env.setClock(Date.parse(progress.deadline_at!));
    const result = dwell ? await env.actor.advance({ ...base, operation_id: randomUUID(), commit_id: randomUUID() })
      : await env.actor.execute({ ...base, execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID() });
    if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(JSON.stringify(result));
  }
}
