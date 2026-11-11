import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { SupportedPlan } from "../../../contracts/src/service-requests.js";
import { PhysicalKnowledge } from "../../../contracts/src/physical-state.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { AddDriver } from "../../src/application/tasks/add-driver.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { createAddInspectionInput, nonemptyInspection } from "./add-inspection.js";
import { addDriverHeartbeat } from "./add-driver-heartbeat.js";
import { fixtureId } from "./action-context.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function serviceAddRuntime(initial: Readonly<{ nonempty?: boolean; partial_stock?: boolean; skip?: boolean }> = {}) {
  const base = initial.nonempty ? nonemptyInspection() : createAddInspectionInput(initial.skip ?? true);
  const seed = { ...base, inventories: base.inventories.map(entry => {
    if (!initial.partial_stock || entry.entity_id !== fixtureId(41)) return entry;
    if (entry.value.knowledge !== PhysicalKnowledge.Known) throw new Error("Known inventory required.");
    return { ...entry, value: { ...entry.value, remaining: { numerator: "1250", denominator: "1" } } };
  }) };
  const env = await waterPositionRuntime(true, { prepare_valve: true, syringe_position: 0, water_position: 0, device_only: true }, seed);
  const heartbeat = addDriverHeartbeat(env), instance = env.options.service_instance_id;
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: new Date().toISOString() });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const factory = vi.fn((candidate: Parameters<NonNullable<ServiceApplicationOptions["add_factory"]>>[0]) => new AddDriver({ ...env.options, store: candidate.store, next_id: randomUUID }));
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: null, store: env.writer, admission: new RequestAdmission(instance),
    authorize: (principal, capability) => authority.authorize(principal, capability), validateCurrentIdentity: principal => authority.validateCurrentIdentity(principal), uuid: randomUUID,
    clock: { now: Date.now, monotonicNow: () => performance.now(), sleep: ms => new Promise(resolve => { setTimeout(resolve, ms); }) },
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: env.input.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }),
    context: () => ({ device: env.writer.readDevice(env.input.device.entity_id)!, inventories: env.input.inventories.map(entry => env.writer.readInventory(entry.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleAdd], add_factory: factory };
  const app = new ServiceApplication(options), request = (purpose: ClientPurpose = ClientPurpose.Management, request_id = randomUUID()) => ({ service_instance_id: instance,
    request_id, principal: { purpose, session_id: fixtureId(802), credential_version: 1 } });
  const close = async () => { try { await app.drain(); } finally { await heartbeat.close(); } };
  return { ...env, ...heartbeat, deviceOptions: env.options, options, app, request, factory, close };
}
