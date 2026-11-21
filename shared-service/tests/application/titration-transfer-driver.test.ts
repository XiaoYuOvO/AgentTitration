import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferDirection, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { RefillRequestPhase, RefillStage } from "../../../contracts/src/titration-progress.js";
import { prepareTitrationTargetCommit } from "../../src/application/tasks/titration/titration-target-commit.js";
import { TitrationTransferDriver } from "../../src/application/tasks/titration/titration-transfer-driver.js";
import { WaterDispenseExecutionStatus as Status } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { titrationTargetPositionRuntime } from "../fixtures/titration-target-position.js";
import { refillWriteInput, titrationRefillRuntime } from "../fixtures/titration-refill-runtime.js";
import { refillTargetCursor } from "../fixtures/titration-refill-target.js";
import { replayVisionObservation } from "../fixtures/vision-ready-observation.js";

it("首次目标传输通过真实查询、定位与切阀进入视觉阶段", async () => {
  const env = await titrationTargetPositionRuntime(false, 100);
  try {
    const actor = new TitrationTransferDriver({ ...env.options, store: env.writer, next_id: randomUUID });
    const { position_operation_id, position_commit_id } = env.queryRequest();
    const result = await actor.execute({ ...refillTargetCursor(env), correlation: {}, direction: TransferDirection.Dispense,
      position_anchor: { position_operation_id, position_commit_id } });
    expect(result, JSON.stringify(result)).toMatchObject({ status: Status.Succeeded, task: { value: { progress: {
      stage: TitrationStage.Vision, transfer_progress: { stage: TransferStage.Done }, used_steps: "0" }, inflight_unit: null } } });
  } finally { await env.port.close(); }
}, 60000);

it("同一驱动完成真实补取、返回目标及开窗并可重放", async () => {
  const env = await titrationRefillRuntime();
  try {
    const actor = new TitrationTransferDriver({ ...env.options, store: env.writer, next_id: randomUUID });
    const refill = refillWriteInput(env);
    expect((await env.writer.startTitrationRefill(env.session, env.binding_id, refill)).status).toBe(WriteStatus.Durable);
    const source = await actor.execute({ ...refillTargetCursor(env), correlation: {}, direction: TransferDirection.Aspirate,
      position_anchor: { position_operation_id: refill.operation_id, position_commit_id: refill.commit_id } });
    expect(source, JSON.stringify(source)).toMatchObject({ status: Status.Succeeded, task: { value: { progress: {
      stage: TitrationStage.Refill, refill_stage: RefillStage.LiftAfter, transfer_progress: { stage: TransferStage.Done }, used_steps: "4" } } } });
    const current = env.current(), parent = current.task.value.progress!;
    const prepare = prepareTitrationTargetCommit({ ...current, now_ms: env.options.now() }, {
      commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id, transfer_node_id: randomUUID(), correlation: {},
    });
    expect((await env.writer.commit(prepare)).status).toBe(WriteStatus.Durable);
    const target = await actor.execute({ ...refillTargetCursor(env), correlation: {}, direction: TransferDirection.Dispense,
      position_anchor: { position_operation_id: prepare.correlation.operation_id, position_commit_id: prepare.commit_id } });
    if (target.status !== Status.Succeeded) throw new Error(JSON.stringify(target));
    expect(target.task.value.progress).toMatchObject({ refill_stage: RefillStage.Done, refill_request: { phase: RefillRequestPhase.Ready } });
    expect((await env.writer.openRefillVisionWindow(env.session, env.binding_id, env.request.request_id, target.valve_operation_id,
      { commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(), now_ms: env.options.now() })).status).toBe(WriteStatus.Durable);
    const replay = replayVisionObservation(env), after = env.current();
    expect(replay.readTask(after.task.entity_id)).toEqual(after.task);
    expect(replay.readDevice(after.device.entity_id)).toEqual(after.device);
  } finally { env.session.release(env.binding_id); await env.port.close(); }
}, 60000);
