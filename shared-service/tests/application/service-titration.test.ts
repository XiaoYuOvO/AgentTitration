import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { ClientPurpose } from "../../../contracts/src/common.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { QueryStatus, ServiceOperation, SupportedPlan } from "../../../contracts/src/service-requests.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import { ServiceApplication } from "../../src/application/service-application.js";
import { TitrationRunDriver } from "../../src/application/tasks/titration-run-driver.js";
import { RuntimeWaitClock } from "../../src/infrastructure/runtime/runtime-wait-clock.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { AdmissionStatus } from "../../src/ports/admission.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { RequestAdmission } from "../../src/service/request-admission.js";
import { addDriverHeartbeat } from "../fixtures/add-driver-heartbeat.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

it("应用受理单滴定后只启动一次运行，完成后释放实验名额", async () => {
  const seed = createTitrationInspectionInput("1150", "2");
  const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: 100, device_only: true }, seed);
  const heartbeat = addDriverHeartbeat(env), clock = new RuntimeWaitClock();
  const instance = env.options.service_instance_id, device_id = seed.device.entity_id;
  const vision = new SimulatedVisionPort({ clock, connection_id: randomUUID() });
  const factory = vi.fn(() => new TitrationRunDriver({ ...env.options, store: env.writer, next_id: randomUUID, clock, vision,
    vision_ready_timeout_ms: 1000, client: {
      async nextDose() { return { request_id: randomUUID(), logical_operation_id: randomUUID(), volume_ml: 0.000575 }; },
      async review({ final_review_id }) { return { final_review_id, outcome: FinalReviewOutcome.Completed }; },
    } }));
  const app = new ServiceApplication({ service_instance_id: instance, initial_active_task_id: null, admission: new RequestAdmission(instance),
    authorize: () => null, validateCurrentIdentity: () => null, clock, uuid: randomUUID, store: env.writer,
    storage: () => ({ writable: env.policy.authorization().mode === SendAuthorizationMode.Normal, storage_epoch: env.writer.status().storage_epoch }),
    resources: () => ({ snapshot: seed.task.value.snapshot, resources: seed.task.value.acceptance_resources! }),
    context: () => ({ device: env.writer.readDevice(device_id)!, inventories: seed.inventories.map(item => env.writer.readInventory(item.entity_id)!), facts: [] }),
    supported_plans: [SupportedPlan.AllWait, SupportedPlan.SingleTitrate], titration_factory: factory });
  const principal = { purpose: ClientPurpose.Management, session_id: randomUUID(), credential_version: 1 } as const;
  const request = { principal, service_instance_id: instance, request_id: randomUUID() };
  const plan = { ...seed.task.value.plan, confirm: true } as const;
  try {
    const accepted = await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan));
    if (accepted.status === AdmissionStatus.Rejected || accepted.record.task_id === null) throw new Error(JSON.stringify(accepted));
    const task_id = accepted.record.task_id;
    expect(accepted).toMatchObject({ record: { result: { status: TaskStatus.Accepted, task_version: 1 } } });
    expect(await app.submit(ServiceOperation.TaskSubmit, request, structuredClone(plan))).toMatchObject({ record: accepted.record });
    await app.drain();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(await app.query(ServiceOperation.TaskGet, principal, { task_id })).toMatchObject({ status: QueryStatus.Ok, data: {
      status: TaskStatus.Succeeded, execution_blocked: null, progress: { stage: TitrationStage.Done, used_steps: "23" },
    } });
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
