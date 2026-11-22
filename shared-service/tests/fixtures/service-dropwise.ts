import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { confirmResidueReference } from "../../src/infrastructure/runtime/runtime-residue-reference.js";
import { createHash, randomUUID } from "node:crypto";
import { vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { DropwiseDriver } from "../../src/application/tasks/transfer/dropwise-driver.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { fixtureId } from "./action-context.js";
import { addDriverHeartbeat } from "./add-driver-heartbeat.js";
import { createDropwiseInspectionInput } from "./dropwise-inspection.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function serviceDropwiseRuntime(initial: Readonly<{ nonempty?: boolean; same_source_residue?: boolean; syringe_position?: number }> = {}) {
  const base = createDropwiseInspectionInput(initial.same_source_residue ? "576" : initial.nonempty ? "1" : "0", "1", fixtureId(initial.same_source_residue ? 41 : 42));
  const { content_hash: _hash, ...snapshot } = base.task.value.snapshot, transfer = snapshot.actions.transfer_valve;
  if (!transfer) throw new Error("Transfer valve fixture required.");
  const content = { ...snapshot, actions: { ...snapshot.actions, transfer_valve: { ...transfer, settle_ms: 0 } } };
  const seed = { ...base, task: { ...base.task, value: { ...base.task.value,
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { z: 0, missing_versions: true, prepare_valve: true,
    syringe_position: initial.syringe_position ?? (initial.same_source_residue ? 100 : 0), water_position: 0, device_only: true }, seed);
  const heartbeat = addDriverHeartbeat(env), instance = env.options.service_instance_id;
  let clock = Date.now();
  const setNow = (value: number) => {
    if (!Number.isSafeInteger(value) || value < clock) throw new Error("Monotone integer clock required.");
    clock = value;
  };
  const deviceOptions = { ...env.options, now: () => clock, next_id: randomUUID };
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: new Date(clock).toISOString() });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const factory = vi.fn((candidate: Parameters<NonNullable<ServiceApplicationOptions["dropwise_factory"]>>[0]) =>
    new DropwiseDriver({ ...deviceOptions, store: candidate.store }));
  const device_id = env.input.device.entity_id;
  const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer, device_id, snapshot_refs: env.options.snapshot_refs });
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: null,
    store: env.writer, admission: new RequestAdmission(instance), uuid: randomUUID,
    authorize: (principal, capability) => authority.authorize(principal, capability),
    validateCurrentIdentity: principal => authority.validateCurrentIdentity(principal),
    clock: { now: () => clock, monotonicNow: () => clock, sleep: async ms => { setNow(clock + ms); } },
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: env.input.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }),
    context: () => ({ device: env.writer.readDevice(env.input.device.entity_id)!, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!), facts: [] }),
    confirm_residue_reference: (position, profile, trace, authorized) => confirmResidueReference(commands, () => env.writer.peekDevice(device_id)!, position, profile, trace, authorized),
    dropwise_factory: factory };
  const app = new ServiceApplication(options), request = (purpose: ClientPurpose = ClientPurpose.Management, request_id = randomUUID()) => ({
    service_instance_id: instance, request_id, principal: { purpose, session_id: fixtureId(802), credential_version: 1 } });
  const close = async () => { try { await app.drain(); } finally { await heartbeat.close(); } };
  return { ...env, ...heartbeat, env, deviceOptions, options, authority, app, factory, request, setNow, current: () => clock, close };
}
