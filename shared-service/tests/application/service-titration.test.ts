import { StandaloneCleanRoute } from "../../../contracts/src/simulation-snapshot.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { DeviceResource, NativeOperation } from "../../../contracts/src/device.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { ActionType, ResiduePolicy } from "../../../contracts/src/plan.js";
import { QueryStatus, ServiceOperation } from "../../../contracts/src/service-requests.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind } from "../../../contracts/src/journal.js";
import { ReferenceKind } from "../../../contracts/src/device-results.js";
import { FinalReviewOutcome, TitrationLifecycleOperation } from "../../../contracts/src/titration-lifecycle-commit.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { RequestContext } from "../../../contracts/src/runtime.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { TitrationRunDriver } from "../../src/application/tasks/titration/titration-run-driver.js";
import { RuntimeDeviceCommands } from "../../src/infrastructure/runtime/runtime-device-commands.js";
import { confirmResidueReference } from "../../src/infrastructure/runtime/runtime-residue-reference.js";
import { RuntimeClock } from "../../src/infrastructure/runtime/runtime-wait-clock.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { addDriverHeartbeat } from "../fixtures/add-driver-heartbeat.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

function revisionInput(task: SimulationTaskEntity) {
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, expected_plan_revision: task.value.plan_revision,
    pause_id: task.value.pause!.pause_id, declared_current_volume_ml: 0.000575, additional_budget_ml: 0.0001,
    reason: "复核目标管液量", authorization_source: "操作者授权" };
}
async function reviseAndResume(app: ServiceApplication, task: SimulationTaskEntity, request: RequestContext) {
  const revision = revisionInput(task);
  const call = { ...request, request_id: randomUUID() };
  const vision = { ...call, principal: { ...call.principal, purpose: ClientPurpose.Vision } };
  expect(await app.reviseTitrationBudget(vision, revision)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.PermissionDenied } });
  const result = await app.reviseTitrationBudget(call, revision);
  expect(result).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Succeeded, result: { status: TaskStatus.Paused, plan_revision: 2 } } });
  expect(await app.reviseTitrationBudget(call, { ...revision, resume_after_revision: false })).toMatchObject({ status: AdmissionStatus.Duplicate });
  expect(await app.reviseTitrationBudget({ ...call, request_id: randomUUID() }, revision)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.TaskVersionConflict } });
  const view = await app.query(ServiceOperation.TaskGet, request.principal, { task_id: task.entity_id });
  if (view.status !== QueryStatus.Ok || "pruned" in view.data || !view.data.pause) throw new Error(JSON.stringify(view));
  const resume = { task_id: task.entity_id, expected_task_version: view.data.task_version, expected_plan_revision: view.data.plan_revision, pause_id: view.data.pause.pause_id };
  const context = { ...request, request_id: randomUUID() };
  const resumed = await app.resumeTitration(context, resume);
  expect(resumed, JSON.stringify(resumed)).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Succeeded, result: { status: TaskStatus.Running, plan_revision: 2 } } });
  expect(await app.resumeTitration(context, resume)).toMatchObject({ status: AdmissionStatus.Duplicate });
}

async function atomicRevision(app: ServiceApplication, task: SimulationTaskEntity, request: RequestContext, vision: SimulatedVisionPort) {
  const input = { ...revisionInput(task), resume_after_revision: true }, next = () => ({ ...request, request_id: randomUUID() });
  const deliver = vision.deliver.bind(vision);
  const spy = vi.spyOn(vision, "deliver").mockImplementationOnce(async (project, signal) => ({ ...await deliver(project, signal), camera_ready: false }));
  const refused = await app.reviseTitrationBudget(next(), input);
  expect(refused).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Failed } });
  const paused = await app.query(ServiceOperation.TaskGet, request.principal, { task_id: task.entity_id });
  expect(paused).toMatchObject({ data: { status: TaskStatus.Paused, plan_revision: task.value.plan_revision,
    task_version: task.value.task_version, budgets: task.value.budgets, pause: task.value.pause } });
  spy.mockRestore();
  const scope = next(), result = await app.reviseTitrationBudget(scope, input);
  expect(result, JSON.stringify(result)).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Succeeded,
    result: { status: TaskStatus.Running, plan_revision: 2, task_version: task.value.task_version + 1, progress_seq: task.value.progress_seq + 1 } } });
  expect(await app.reviseTitrationBudget(scope, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
  expect(await app.reviseTitrationBudget(scope, { ...input, resume_after_revision: false })).toMatchObject({
    status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.RequestConflict },
  });
}

async function cancelBudgetPause(app: ServiceApplication, task: SimulationTaskEntity, request: RequestContext) {
  expect(task.value.pause).toMatchObject({ reason: PauseReason.BudgetExhausted, locked: false });
  const call = { ...request, request_id: randomUUID() };
  const input = { task_id: task.entity_id, expected_task_version: task.value.task_version };
  const result = await app.controlTask(TaskCommitOperation.Cancel, call, input);
  expect(result).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Succeeded, result: { status: TaskStatus.Cancelled } } });
  expect(await app.controlTask(TaskCommitOperation.Cancel, call, input)).toMatchObject({ status: AdmissionStatus.Duplicate });
}

it.each(["unchanged", "explicit", "atomic", "cancel", "residue", "unknown_residue", "single_residue", "auto_clean", "auto_only"] as const)("滴定动作完成后可接受下一任务，管理路径 %s", async mode => {
  const auto = mode === "auto_clean" || mode === "auto_only";
  const residue = auto || mode === "residue" || mode === "unknown_residue" || mode === "single_residue", revise = mode !== "unchanged" && !residue;
  const base = createTitrationInspectionInput(revise || residue ? "1350" : "1150", "2");
  const { content_hash: _hash, ...content } = base.task.value.snapshot;
  const single = { ...content, actions: { ...content.actions, attached_clean_route: StandaloneCleanRoute.SyringeOnly } };
  const seed = mode === "single_residue" ? { ...base, task: { ...base.task, value: { ...base.task.value,
    snapshot: { ...single, content_hash: createHash("sha256").update(canonicalJson(single)).digest("hex") } } } } : base;
  const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: auto ? 27 : 100, ...(residue && { water_position: 0 }), device_only: true }, seed);
  const heartbeat = addDriverHeartbeat(env), clock = new RuntimeClock();
  const instance = env.options.service_instance_id, device_id = seed.device.entity_id;
  const vision = new SimulatedVisionPort({ clock, connection_id: randomUUID() });
  const commands = new RuntimeDeviceCommands({ device: env.port, policy: env.policy, writer: env.writer, device_id, snapshot_refs: env.options.snapshot_refs });
  let beforeLock: SimulationTaskEntity | null = null;
  let activeId = "";
  if (mode === "unknown_residue") {
    const checkResidue = env.writer.checkTitrationResidue.bind(env.writer);
    vi.spyOn(env.writer, "checkTitrationResidue").mockImplementationOnce(async (endpoint, identity) => {
      beforeLock = env.writer.readTask(activeId);
      const device = env.writer.peekDevice(device_id)!.value;
      await commands.execute({ operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Syringe, delta_steps: -1,
        speed_raw: 900, pump_version: device.resources.SYRINGE.resource_version!, valve_version: device.liquid_path.valve.valve_version!, timeout_ms: 5000 } }, true);
      return checkResidue(endpoint, identity);
    });
  }
  let reviews = 0;
  const factory = vi.fn(() => new TitrationRunDriver({ ...env.options, store: env.writer, next_id: randomUUID, clock, vision,
    vision_ready_timeout_ms: 1000, client: {
      async nextDose(window) {
        return { request_id: randomUUID(), logical_operation_id: randomUUID(), volume_ml: window.binding.plan_revision === 1 ? 0.000575 : 0.0001 };
      },
      async review({ final_review_id }) {
        return { final_review_id, outcome: ++reviews === 1 && revise ? FinalReviewOutcome.NeedsMore : FinalReviewOutcome.Completed };
      },
    } }));
  let referenceFailure: unknown;
  const app = new ServiceApplication({ service_instance_id: instance, initial_active_task_id: null, admission: new RequestAdmission(instance),
    authorize: () => null, validateCurrentIdentity: () => null, clock, uuid: randomUUID, store: env.writer,
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: seed.task.value.snapshot, resources: seed.task.value.acceptance_resources! }),
    context: () => ({ device: env.writer.readDevice(device_id)!, inventories: seed.inventories.map(item => env.writer.readInventory(item.entity_id)!), facts: [] }),
    confirm_residue_reference: (position, profile, trace, authorized) => confirmResidueReference(commands, () => env.writer.peekDevice(device_id)!, position, profile, trace, authorized).catch(cause => { referenceFailure = cause; throw cause; }),
    titration_factory: factory });
  const principal = { purpose: ClientPurpose.Management, session_id: randomUUID(), credential_version: 1 } as const;
  const request = { principal, service_instance_id: instance, request_id: randomUUID() };
  const suffix = mode === "explicit" || residue ? [{ action: ActionType.Wait, seconds: 0.001 } as const] : [];
  const plan = { ...seed.task.value.plan, move_list: [...seed.task.value.plan.move_list.map(action => action.action === ActionType.Titrate && residue ? { ...action, post_clean_count: mode === "auto_only" ? 0 : 2, ...(!auto && { residue_policy: ResiduePolicy.Manual }) } : action), ...suffix], confirm: true } as const;
  try {
    const accepted = await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan));
    if (accepted.status === AdmissionStatus.Rejected || accepted.record.task_id === null) throw new Error(JSON.stringify(accepted));
    const task_id = accepted.record.task_id;
    activeId = task_id;
    expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } });
    expect(await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan))).toMatchObject({ record: accepted.record });
    await app.drain();
    const paused = env.writer.readTask(task_id)!;
    const deviceBeforeCancel = env.writer.readDevice(device_id);
    if (residue && !auto) {
      const progress = paused.value.progress, device = deviceBeforeCancel!;
      if (progress?.action !== ActionType.Titrate || !progress.endpoint || !paused.value.pause) throw new Error("Confirmed endpoint required.");
      const disposition = { endpoint_event_id: progress.endpoint.event_id, expected_device_state_version: device.value.device_state_version,
        syringe_volume_ml: 0 as const, syringe_position_steps: 0, note: "现场已清空针筒并核实停机位置" };
      const input = { task_id, expected_task_version: paused.value.task_version, expected_plan_revision: paused.value.plan_revision,
        pause_id: paused.value.pause.pause_id, residue_disposition: disposition };
      const resume = (arg: typeof input) => app.resumeTitration({ ...request, request_id: randomUUID() }, arg);
      if (mode === "unknown_residue") {
        const before = beforeLock as SimulationTaskEntity | null;
        if (!before) throw new Error("缺少终点发布时的任务版本。");
        expect(paused.version).toBe(before.version + 1);
        expect(paused.value.task_version).toBe(before.value.task_version + 1);
        expect(paused.value.pause).toMatchObject({ reason: PauseReason.DeviceUnknown, locked: true,
          allowed_operations: [TaskAllowedOperation.Cancel, TaskAllowedOperation.Reconcile] });
        expect(device.value.liquid_path.syringe_contents.knowledge).toBe(StateCertainty.Unknown);
        await heartbeat.pauseHeartbeat();
        const sent = vi.spyOn(env.port, "submit");
        expect(await resume(input)).toMatchObject({ status: AdmissionStatus.Rejected, error: { code: ApiErrorCode.PreconditionFailed } });
        await app.drain();
        expect(sent).not.toHaveBeenCalled();
        expect(env.writer.readTask(task_id)).toEqual(paused);
        expect(env.writer.readDevice(device_id)).toEqual(device);
        const recovered = replayVisionObservation(env);
        expect(recovered.readTask(task_id)).toEqual(paused);
        expect(recovered.readDevice(device_id)).toEqual(device);
        return;
      }
      expect(paused.value.pause).toMatchObject({ reason: PauseReason.ResidueRemaining, locked: false });
      const current = device.value.resources.SYRINGE.position;
      if (current.knowledge !== StateCertainty.Known) throw new Error("Confirmed syringe position required.");
      expect(await resume({ ...input, expected_task_version: input.expected_task_version - 1 })).toMatchObject({ status: AdmissionStatus.Rejected });
      expect(await resume({ ...input, residue_disposition: { ...disposition, expected_device_state_version: disposition.expected_device_state_version - 1 } }))
        .toMatchObject({ status: AdmissionStatus.Rejected, error: { message: expect.stringContaining("刷新注射泵读数") } });
      expect(await resume({ ...input, residue_disposition: { ...disposition, endpoint_event_id: randomUUID() } }))
        .toMatchObject({ status: AdmissionStatus.Rejected, error: { message: expect.stringContaining("endpoint_event_id") } });
      expect(env.writer.readTask(task_id)).toEqual(paused);
      expect(current.value).toBe(77);
      const management = { ...request, request_id: randomUUID() };
      const acceptedResume = await app.resumeTitration(management, input);
      expect(acceptedResume, String(referenceFailure ?? JSON.stringify(acceptedResume))).toMatchObject({ status: AdmissionStatus.Accepted, record: { status: RequestStatus.Succeeded } });
      const records = env.files.bytes.toString("utf8").trimEnd().split("\n").map(line => JSON.parse(line));
      const disposal = records.find(record => record.event_type === JournalEventType.TitrationLifecycleCommitted && record.payload.operation === TitrationLifecycleOperation.DisposeResidue);
      expect(disposal).toMatchObject({ correlation: { request_id: management.request_id, task_id, action_id: progress.action_id },
        payload: { input_event_ids: [disposition.endpoint_event_id, expect.any(String)] } });
      const observed = records.find(record => record.event_id === disposal.payload.input_event_ids[1]);
      expect(observed).toMatchObject({ event_type: JournalEventType.DeviceObservation,
        correlation: { request_id: management.request_id, session_id: principal.session_id, task_id, action_id: progress.action_id },
        payload: { observation: { kind: ObservationKind.ResourceState, resource: DeviceResource.Syringe,
          state: { ref_kind: ReferenceKind.Manual, estimated_steps: 0, busy: false } } } });
      expect(observed.record_seq).toBeLessThan(disposal.record_seq);
    }
    if (mode === "explicit") await reviseAndResume(app, paused, request);
    if (mode === "atomic") await atomicRevision(app, paused, request, vision);
    if (mode === "cancel") await cancelBudgetPause(app, paused, request);
    await app.drain();
    if (!residue) expect(factory).toHaveBeenCalledTimes(mode === "atomic" ? 3 : mode === "explicit" ? 2 : 1);
    const expected = mode === "cancel"
      ? { status: TaskStatus.Cancelled, progress: paused.value.progress, budgets: paused.value.budgets }
      : mode === "explicit" || residue ? { status: TaskStatus.Succeeded, action_index: 1, progress: { action: ActionType.Wait, completed: true },
        budgets: [{ action_index: 0, used_steps: residue ? "23" : "27" }] }
      : { status: TaskStatus.Succeeded, progress: { stage: TitrationStage.Done, used_steps: revise ? "27" : "23" } };
    const view = await app.query(ServiceOperation.TaskGet, principal, { task_id });
    expect(view).toMatchObject({ status: QueryStatus.Ok,
      data: { ...expected, execution_blocked: null },
    });
    if (residue && !auto) {
      const state = env.writer.readDevice(device_id)!.value;
      expect(state.resources.SYRINGE.position.value).toBe(0);
      expect(state.resources.SYRINGE.board_position.value).toBe(deviceBeforeCancel!.value.resources.SYRINGE.board_position.value);
      expect(state.liquid_path).toMatchObject({ last_source: null, invalidated_by: null, last_completed_action: { action: ActionType.Titrate, action_id: paused.value.action_ids[0] } });
      const stock = env.writer.readInventory(seed.task.value.snapshot.bindings.syringe_clean)!;
      expect(stock.value.remaining).toEqual({ numerator: mode === "single_residue" ? "90000000" : "86500000", denominator: "1" });
    }
    if (auto) {
      expect(env.writer.readDevice(device_id)?.value.liquid_path.syringe_contents.value?.volume_nl.numerator).toBe("0");
      expect(env.writer.readDevice(device_id)?.value.resources.SYRINGE.position.value).toBe(0);
    }
    if (mode === "cancel") expect(env.writer.readDevice(device_id)).toEqual(deviceBeforeCancel);
    const replay = replayVisionObservation(env);
    expect(replay.readTask(task_id)).toEqual(env.writer.readTask(task_id));
    expect(replay.readDevice(device_id)).toEqual(env.writer.readDevice(device_id));
    const next = await app.submit(ServiceOperation.TaskSubmit, { ...request, request_id: randomUUID() }, { confirm: true,
      move_list: [{ action: ActionType.Wait, seconds: 0.001 }] });
    expect(next).toMatchObject({ record: { result: { status: TaskStatus.Accepted } } });
  } finally {
    clock.stop();
    try { await app.drain(); } finally { await heartbeat.close(); }
  }
}, 60000);
