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
