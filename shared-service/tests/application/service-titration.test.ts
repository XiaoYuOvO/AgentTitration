import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { QueryStatus, ServiceOperation, SupportedPlan } from "../../../contracts/src/service-requests.js";
import { PauseReason, TaskStatus } from "../../../contracts/src/task-state.js";
import { TaskCommitOperation } from "../../../contracts/src/task-commit.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import { ApiErrorCode, RequestStatus } from "../../../contracts/src/runtime.js";
import type { RequestContext } from "../../../contracts/src/runtime.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { TitrationRunDriver } from "../../src/application/tasks/titration/titration-run-driver.js";
import { RuntimeWaitClock } from "../../src/infrastructure/runtime/runtime-wait-clock.js";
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
  if (view.status !== QueryStatus.Ok || !view.data.pause) throw new Error(JSON.stringify(view));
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

it.each(["unchanged", "explicit", "atomic", "cancel"] as const)("应用结束滴定并释放实验名额，预算管理方式 %s", async mode => {
  const revise = mode !== "unchanged";
  const seed = createTitrationInspectionInput(revise ? "1350" : "1150", "2");
  const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: 100, device_only: true }, seed);
  const heartbeat = addDriverHeartbeat(env), clock = new RuntimeWaitClock();
  const instance = env.options.service_instance_id, device_id = seed.device.entity_id;
  const vision = new SimulatedVisionPort({ clock, connection_id: randomUUID() });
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
  const app = new ServiceApplication({ service_instance_id: instance, initial_active_task_id: null, admission: new RequestAdmission(instance),
    authorize: () => null, validateCurrentIdentity: () => null, clock, uuid: randomUUID, store: env.writer,
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: seed.task.value.snapshot, resources: seed.task.value.acceptance_resources! }),
    context: () => ({ device: env.writer.readDevice(device_id)!, inventories: seed.inventories.map(item => env.writer.readInventory(item.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleTitrate], titration_factory: factory });
  const principal = { purpose: ClientPurpose.Management, session_id: randomUUID(), credential_version: 1 } as const;
  const request = { principal, service_instance_id: instance, request_id: randomUUID() };
  const suffix = mode === "explicit" ? [{ action: ActionType.Wait, seconds: 0.001 } as const] : [];
  const plan = { ...seed.task.value.plan, move_list: [...seed.task.value.plan.move_list, ...suffix], confirm: true } as const;
  try {
    const accepted = await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan));
    if (accepted.status === AdmissionStatus.Rejected || accepted.record.task_id === null) throw new Error(JSON.stringify(accepted));
    const task_id = accepted.record.task_id;
    expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } });
    expect(await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan))).toMatchObject({ record: accepted.record });
    await app.drain();
    const paused = env.writer.readTask(task_id)!;
    const deviceBeforeCancel = env.writer.readDevice(device_id);
    if (mode === "explicit") await reviseAndResume(app, paused, request);
    if (mode === "atomic") await atomicRevision(app, paused, request, vision);
    if (mode === "cancel") await cancelBudgetPause(app, paused, request);
    await app.drain();
    expect(factory).toHaveBeenCalledTimes(mode === "atomic" ? 3 : mode === "explicit" ? 2 : 1);
    const expected = mode === "cancel"
      ? { status: TaskStatus.Cancelled, progress: paused.value.progress, budgets: paused.value.budgets }
      : mode === "explicit" ? { status: TaskStatus.Succeeded, action_index: 1, progress: { action: ActionType.Wait, completed: true },
        budgets: [{ action_index: 0, used_steps: "27" }] }
      : { status: TaskStatus.Succeeded, progress: { stage: TitrationStage.Done, used_steps: revise ? "27" : "23" } };
    expect(await app.query(ServiceOperation.TaskGet, principal, { task_id })).toMatchObject({ status: QueryStatus.Ok,
      data: { ...expected, execution_blocked: null },
    });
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
