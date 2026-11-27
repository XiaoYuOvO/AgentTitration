import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { FinalReviewOutcome } from "../../../contracts/src/titration-lifecycle-commit.js";
import { TitrationFinishStatus } from "../../src/application/tasks/titration/titration-finish-driver.js";
import { TitrationRunDriver } from "../../src/application/tasks/titration/titration-run-driver.js";
import type { TitrationRunWindow } from "../../src/application/tasks/titration/titration-run-driver.js";
import { SimulatedVisionPort } from "../../src/infrastructure/simulation/simulated-vision-port.js";
import { VisionConnectionState } from "../../src/ports/vision.js";
import { createTitrationInspectionInput } from "../fixtures/titration-inspection.js";
import { VisionTestClock } from "../fixtures/titration-vision.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";
import { waterPositionRuntime } from "../fixtures/water-position-runtime.js";

it("从已受理任务经同一视觉绑定完成两段加液及收尾", async () => {
  const env = await waterPositionRuntime(true, { z: 100, missing_versions: true, prepare_valve: true, syringe_position: 100, accepted_only: true },
    createTitrationInspectionInput("1150", "2"));
  try {
    const windows: TitrationRunWindow[] = [];
    const registered: { speed_raw: number; applied_flow_ml_min: number }[] = [];
    const timer = new VisionTestClock();
    const clock = { now: env.options.now, monotonicNow: () => timer.monotonicNow(), sleep: (ms: number, signal?: AbortSignal) => timer.sleep(ms, signal) };
    const vision = new SimulatedVisionPort({ clock, connection_id: randomUUID() });
    const driver = new TitrationRunDriver({ ...env.options, store: env.writer, next_id: randomUUID, clock, vision, vision_ready_timeout_ms: 100,
      client: {
        async nextDose(window) {
          windows.push(window);
          const volume_ml = [0.0001, 0.000475][windows.length - 1];
          if (volume_ml === undefined) throw new Error("Unexpected dose window.");
          return { request_id: randomUUID(), logical_operation_id: randomUUID(), volume_ml, target_flow_ml_min: 0.000001,
            brake: { control: { signal: new AbortController().signal, registered: speed => registered.push(speed) }, finish() {} } };
        },
        async review({ final_review_id, progress_seq }) {
          expect(progress_seq).toBeGreaterThan(windows[1]!.progress_seq);
          return { final_review_id, outcome: FinalReviewOutcome.Completed };
        },
      },
    });
    const initial = env.current().task;
    const result = await driver.execute({ task_id: initial.entity_id, expected_task_version: initial.value.task_version,
      action_id: initial.value.action_ids[0]!, action_index: 0, parent_node_id: randomUUID(), correlation: {} }, new AbortController().signal);
    expect(result, JSON.stringify(result)).toMatchObject({ status: TitrationFinishStatus.Completed, task: { value: {
      status: TaskStatus.Succeeded, progress: { stage: TitrationStage.Done, used_steps: "23" }, inflight_unit: null } } });
    expect(registered.map(speed => speed.speed_raw)).toEqual([36, 36]);
    expect(registered[0]?.applied_flow_ml_min).toBeGreaterThan(0.000001);
    expect(windows.map(window => window.used_steps)).toEqual(["0", "4"]);
    expect(windows[0]?.binding.binding_id).toBe(windows[1]?.binding.binding_id);
    expect(windows[0]?.dose_epoch).not.toBe(windows[1]?.dose_epoch);
    expect(vision.connections()).toMatchObject([{ state: VisionConnectionState.Available, binding_id: null }]);
    const replay = replayVisionObservation(env), current = env.current();
    expect(replay.readTask(initial.entity_id)).toEqual(current.task);
    expect(replay.readDevice(current.device.entity_id)).toEqual(current.device);
  } finally { await env.port.close(); }
}, 60000);
