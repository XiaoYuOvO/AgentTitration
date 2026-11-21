import { createHash, randomUUID } from "node:crypto";
import { vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { SupportedPlan } from "../../../contracts/src/service-requests.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { ShakeDriver } from "../../src/application/tasks/actions/shake-driver.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { fixtureId } from "./action-context.js";
import { addDriverHeartbeat } from "./add-driver-heartbeat.js";
import { createShakePositionContext } from "./shake-position.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function serviceShakeRuntime(initial: Readonly<{ timeout_ms?: number; dwell_ms?: number }> = {}) {
  const base = createShakePositionContext(), { content_hash: _hash, ...fixed } = base.task.value.snapshot;
  const content = { ...fixed, actions: { ...fixed.actions, shake: { ...fixed.actions.shake, dwell_ms: initial.dwell_ms ?? 25 } },
    resource_profiles: { ...fixed.resource_profiles, RACK: { ...fixed.resource_profiles.RACK, operation_timeout_ms: initial.timeout_ms ?? 60000 } } };
  const seed = { ...base, task: { ...base.task, value: { ...base.task.value,
    snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { device_only: true, rack_position: 200 }, seed), heartbeat = addDriverHeartbeat(env), instance = env.options.service_instance_id;
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: new Date().toISOString() });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const factory = vi.fn((candidate: Parameters<NonNullable<ServiceApplicationOptions["shake_factory"]>>[0]) => new ShakeDriver({ ...env.options, store: candidate.store, next_id: randomUUID }));
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: null, store: env.writer, admission: new RequestAdmission(instance),
    authorize: (principal, capability) => authority.authorize(principal, capability), validateCurrentIdentity: principal => authority.validateCurrentIdentity(principal), uuid: randomUUID,
    clock: { now: Date.now, monotonicNow: () => performance.now(), sleep: ms => new Promise(resolve => { setTimeout(resolve, ms); }) },
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: env.input.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }),
    context: () => ({ device: env.writer.readDevice(env.input.device.entity_id)!, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleShake], shake_factory: factory };
  const app = new ServiceApplication(options), request = (purpose: ClientPurpose = ClientPurpose.Management, request_id = randomUUID()) => ({ service_instance_id: instance,
    request_id, principal: { purpose, session_id: fixtureId(802), credential_version: 1 } });
  const close = async () => { try { await app.drain(); } finally { await heartbeat.close(); } };
  return { ...env, ...heartbeat, options, app, request, factory, close };
}
