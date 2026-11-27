import { ActionType } from "../../../contracts/src/plan.js";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CredentialStatus, StartupStatus } from "../../../contracts/src/runtime.js";
import { StorageStatus } from "../../../contracts/src/service-requests.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { RuntimeTaskLogs } from "../../src/infrastructure/runtime/runtime-task-logs.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { createHttpService } from "../../src/service/http-service.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { taskLogFixture } from "./task-log.js";

export async function taskLogHttpFixture(incidents?: import("../../src/ports/management-diagnostics.js").ManagementDiagnosticsPort) {
  const env = taskLogFixture(), base = createActionContext(), instance = fixtureId(1200);
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: "1970-01-01T00:00:00.000Z" });
  const credentials = { schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } }, authority = new CredentialAuthority(credentials);
  const principal = (purpose = ClientPurpose.Management, credential_version = 1) => ({ purpose, credential_version, session_id: fixtureId(1201) });
  let current = { through_record_seq: 3, through_record_hash: env.third.record.record_hash, durable_offset: env.snapshot.ranges[1]!.byte_length };
  const createLogs = (service_instance_id = instance) => new RuntimeTaskLogs({ service_instance_id, files: env.files,
    current: () => ({ closed_ranges: [env.snapshot.ranges[0]!], active_range: env.snapshot.ranges[1]!,
      capture: { ...current, segment_id: env.snapshot.ranges[1]!.segment_id } }), page_default: 1, page_max: 20 });
  const logs = createLogs(), commit = vi.fn(async () => { throw new Error("Queries must not commit."); });
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: env.task_id,
    admission: new RequestAdmission(instance), store: { commit, readTask: id => env.tasks.find(task => task.entity_id === id) ?? null,
      readDevice: () => base.device, readInventory: id => base.inventories.find(inventory => inventory.entity_id === id) ?? null },
    authorize: (actor, capability) => authority.authorize(actor, capability), validateCurrentIdentity: actor => authority.validateCurrentIdentity(actor),
    clock: { now: Date.now, monotonicNow: () => performance.now(), sleep: async () => {} }, uuid: randomUUID,
    resources: () => ({ snapshot: base.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }), context: () => ({ device: base.device, inventories: base.inventories, facts: [] }),
    storage: () => ({ writable: true, storage_epoch: 1 }), task_logs: logs };
  const app = new ServiceApplication(options), identity = { canonical_path: "H:/task-log-fixture", volume_id: "volume", directory_file_id: "directory" };
  const server = await createHttpService({ application: app, authority, service_instance_id: instance, runtime_identity: identity, ...(incidents && { incidents }),
    snapshot: () => ({ schema_version: 1, runtime_identity: identity, startup_status: StartupStatus.Ready, storage_status: StorageStatus.Verified,
      storage_epoch: 1, device_ready: false, device_mode: DeviceMode.Simulated, hardware_verified: false,
      capabilities: { plan_preview: true, task_submit: true, task_read: true, request_read: true, supported_actions: [ActionType.Wait] } }) });
  const headers = (purpose = ClientPurpose.Management) => ({ authorization: `Bearer ${credentials.entries[purpose].token}` });
  return { ...env, app, options, logs, createLogs, server, principal, headers, commit, authority, credentials,
    setCurrent(value: typeof current) { current = value; }, close: () => server.close() };
}
