import { createHash, randomUUID } from "node:crypto";
import { vi } from "vitest";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { Effect, TerminalCode } from "../../../contracts/src/device-results.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { CredentialStatus } from "../../../contracts/src/runtime.js";
import { SupportedPlan } from "../../../contracts/src/service-requests.js";
import { createEmptyTaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import type { ServiceApplicationOptions } from "../../src/application/service-application.js";
import { StandaloneCleanDriver } from "../../src/application/tasks/standalone-clean-driver.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { CredentialAuthority } from "../../src/service/credentials.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { fixtureId } from "./action-context.js";
import { addDriverHeartbeat } from "./add-driver-heartbeat.js";
import { standaloneCleanPumpSeed } from "./standalone-clean-intake-pump.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export async function serviceCleanRuntime(unknown = false) {
  const base = standaloneCleanPumpSeed(), { content_hash: _hash, ...fixed } = base.task.value.snapshot;
  const content = { ...fixed, bindings: { ...fixed.bindings, water_pump: fixtureId(44) }, actions: { ...fixed.actions,
    standalone_clean: { ...fixed.actions.standalone_clean, syringe_dispense: { delta_steps: -40000, speed_raw: 1431 }, water_dispense: { delta_steps: 9000, speed_raw: 1543 } } } };
  const seed = { ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const env = await waterPositionRuntime(true, { device_only: true, prepare_valve: true, syringe_position: 0, water_position: 0 }, seed);
  const heartbeat = addDriverHeartbeat(env), instance = env.options.service_instance_id; let clock = Date.now();
  const entry = (token: string) => ({ token: token.repeat(43), credential_version: 1, status: CredentialStatus.Active, updated_at: new Date().toISOString() });
  const authority = new CredentialAuthority({ schema_version: 1, entries: { management: entry("a"), mcp: entry("b"), vision: entry("c") } });
  const factory = vi.fn((candidate: Parameters<NonNullable<ServiceApplicationOptions["clean_factory"]>>[0]) => new StandaloneCleanDriver({ ...env.options, store: candidate.store, next_id: randomUUID, now: () => clock,
    recorder: { recordRegistered: env.policy.recordRegistered.bind(env.policy), recordObservation(evidence, correlation) {
      const observation = evidence.observation;
      if (unknown && observation.kind === ObservationKind.Terminal && observation.result.operation === NativeOperation.Parallel && observation.result.result_code !== TerminalCode.Rejected)
        return env.policy.recordObservation({ ...evidence, observation: { ...observation, result: { ...observation.result, result_code: TerminalCode.Unknown, effect: Effect.Unknown } } }, correlation);
      return env.policy.recordObservation(evidence, correlation); } } }));
  const options: ServiceApplicationOptions = { service_instance_id: instance, initial_active_task_id: null, store: env.writer, admission: new RequestAdmission(instance),
    authorize: (principal, capability) => authority.authorize(principal, capability), validateCurrentIdentity: principal => authority.validateCurrentIdentity(principal), uuid: randomUUID,
    clock: { now: () => clock, monotonicNow: () => performance.now(), sleep: async ms => { clock += ms; } },
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: env.input.task.value.snapshot, resources: createEmptyTaskAcceptanceResources() }),
    context: () => ({ device: env.writer.readDevice(env.input.device.entity_id)!, inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleClean], clean_factory: factory };
  const app = new ServiceApplication(options), request = (purpose: ClientPurpose = ClientPurpose.Management, request_id = randomUUID()) => ({ service_instance_id: instance,
    request_id, principal: { purpose, session_id: fixtureId(802), credential_version: 1 } });
  const close = async () => { try { await app.drain(); } finally { await heartbeat.close(); } };
  return { ...env, ...heartbeat, options, app, request, factory, close };
}
