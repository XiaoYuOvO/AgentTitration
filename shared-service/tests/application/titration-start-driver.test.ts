import { ClientPurpose } from "../../../contracts/src/common.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { TitrationStartDriver, TitrationStartStatus } from "../../src/application/tasks/titration/titration-start-driver.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";
import { VisionTestClock } from "../fixtures/titration-vision.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

it.each([{ contents: "0", position: 0, intake: true }, { contents: "1151", position: 100, intake: false }])(
  "从已受理任务自动机械就绪并开窗（初始针筒分子 $contents）", async ({ contents, position, intake }) => {
    const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: position, accepted_only: true },
      createTitrationInspectionInput(contents, "2"));
    const clock = new VisionTestClock(), vision = new SimulatedVisionPort({ clock, connection_id: randomUUID() });
    const driver = new TitrationStartDriver({ ...env.options, store: env.writer, next_id: randomUUID, clock, vision, vision_ready_timeout_ms: 100 });
    let ready: Awaited<ReturnType<TitrationStartDriver["execute"]>> | undefined;
    try {
      const initial = env.current().task, action_id = initial.value.action_ids[0]!;
      const request = { task_id: initial.entity_id, expected_task_version: initial.value.task_version, action_id, action_index: 0,
        parent_node_id: randomUUID(), correlation: {} };
      ready = await driver.execute(request);
      if (ready.status !== TitrationStartStatus.Ready) throw new Error(JSON.stringify(ready));
      expect(ready.task.value.progress).toMatchObject({ stage: TitrationStage.Vision, transfer_progress: { stage: TransferStage.Done },
        used_steps: "0", reserved_steps: "0" });
      const window = env.writer.readLatestVisionWindow(initial.entity_id);
      expect(window?.commit.payload.binding.binding_id).toBe(ready.binding_id);
      expect(ready.session.connectedBinding(ready.binding_id)?.binding_id).toBe(window?.commit.payload.binding.binding_id);
      expect(vision.deliveries()[0]?.mechanical_stage).toBe(intake ? TitrationStage.Source : TitrationStage.Target);
      expect(vision.deliveries()[0]!.binding.device_version).toBeLessThan(window!.commit.payload.binding.device_version);
      expect(vision.deliveries()).toHaveLength(1);
      expect(vision.deliveries()[0]?.binding.action_id).toBe(action_id);
      expect(env.writer.readLatestVisionReady(initial.entity_id)?.receipt.record_seq).toBeLessThan(window!.receipt.record_seq);
      const inventory = env.input.inventories[0]!;
      const currentInventory = env.writer.readInventory(inventory.entity_id);
      expect(currentInventory?.version).toBeGreaterThanOrEqual(inventory.version);
      expect(currentInventory?.version === inventory.version).toBe(!intake);
      expect((await driver.execute(request)).status).toBe(TitrationStartStatus.Rejected);
      const replay = replayVisionObservation(env);
      expect(replay.readTask(initial.entity_id)).toEqual(ready.task);
      expect(replay.readLatestVisionWindow(initial.entity_id)).toEqual(window);
      expect(replay.readInventory(inventory.entity_id)).toEqual(currentInventory);
    } finally {
      if (ready?.status === TitrationStartStatus.Ready) ready.session.release(ready.binding_id);
      await env.port.close();
    }
  }, 60000);

it("模型加载失败在首个设备动作前暂停，重试就绪后从同一动作继续", async () => {
  const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: 0, accepted_only: true },
    createTitrationInspectionInput("0", "2"));
  const clock = new VisionTestClock(), options = { ...env.options, store: env.writer, next_id: randomUUID, clock, vision_ready_timeout_ms: 100 };
  const initial = env.current(), task_id = initial.task.entity_id, action_id = initial.task.value.action_ids[0]!;
  const driver = new TitrationStartDriver({ ...options, vision: new SimulatedVisionPort({ clock, connection_id: randomUUID(), model_ready: false }) });
  try {
    const stopped = await driver.execute({ task_id, action_id, action_index: 0, expected_task_version: initial.task.value.task_version,
      parent_node_id: randomUUID(), correlation: {} });
    if (stopped.status !== TitrationStartStatus.Paused) throw new Error(JSON.stringify(stopped));
    const pause = stopped.task.value.pause!;
    expect(pause).toMatchObject({ reason: PauseReason.VisionUnavailable, locked: false });
    expect(env.current().device).toEqual(initial.device);
    const inventory = env.input.inventories[0]!;
    expect(env.writer.readInventory(inventory.entity_id)).toEqual(inventory);
    expect(replayVisionObservation(env).readTask(task_id)).toEqual(stopped.task);
    const readyDriver = new TitrationStartDriver({ ...options, vision: new SimulatedVisionPort({ clock, connection_id: randomUUID() }) });
    const result = await readyDriver.resume({ commit_id: randomUUID(), operation_id: randomUUID(), session_id: randomUUID(),
      purpose: ClientPurpose.Management, request_id: randomUUID(), now_ms: env.options.now(), dose_epoch: randomUUID(),
      input: { task_id, pause_id: pause.pause_id, expected_task_version: stopped.task.value.task_version, expected_plan_revision: stopped.task.value.plan_revision } },
      new AbortController().signal, () => true);
    if (result.status !== TitrationStartStatus.Ready) throw new Error(JSON.stringify(result));
    expect(result.task.value.progress).toMatchObject({ stage: TitrationStage.Vision, action_id });
    result.session.release(result.binding_id);
  } finally { await env.port.close(); }
}, 60000);
