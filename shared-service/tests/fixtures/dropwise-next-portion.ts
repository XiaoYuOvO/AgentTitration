import { createHash, randomUUID } from "node:crypto";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import { prepareDropwiseBatchFinish } from "../../src/application/tasks/transfer/dropwise-batch-finish.js";
import { DropwiseDispenseLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseDispensePumpExecutor } from "../../src/application/tasks/primitives/pump-executors.js";
import { DropwiseDispenseValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { DropwiseIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { DropwiseIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { prepareDropwiseBatchFinishCommit, prepareDropwiseIntakeCommit, prepareDropwiseNextPortionCommit, prepareDropwiseTargetCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { DropwiseSourcePositionExecutor, DropwiseSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { DropwiseTargetPositionExecutor, DropwiseTargetPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createDropwiseBatchFinishInput } from "./dropwise-batch-finish.js";
import { createDropwiseDispensePumpInput } from "./dropwise-dispense-pump.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export function dropwiseParent(input: Readonly<{ task: SimulationTaskEntity }>) {
  const value = input.task.value.progress;
  if (value?.action !== ActionType.Dropwise || value.completed) throw new Error("Dropwise required.");
  return value;
}
export function createDropwiseNextPortionInput(empty = false) {
  const input = createDropwiseBatchFinishInput(false, pump => {
    if (empty) Reflect.set(pump.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "50", denominator: "1" });
    Reflect.set(pump.task.value.snapshot.actions, "dropwise_interval_ms", 10000);
    const { content_hash: _hash, ...content } = pump.task.value.snapshot;
    Reflect.set(pump.task.value.snapshot, "content_hash", createHash("sha256").update(canonicalJson(content)).digest("hex"));
  });
  const result = prepareDropwiseBatchFinish(input, null);
  return structuredClone({ ...input, task: result.changes[0].replacement });
}
export function createNextPortionPumpInput() {
  const input = createDropwiseDispensePumpInput(), interval = createDropwiseNextPortionInput();
  Object.assign(dropwiseParent(input), { portion_index: 1, portion_delivered_steps: "0", delivered_steps: "2", deadline_at: dropwiseParent(interval).deadline_at });
  Object.assign(input.task.value.budgets[0]!, { used_steps: "2", reserved_steps: "2" });
  input.now_ms = Math.max(input.now_ms, interval.now_ms);
  return input;
}
export function nextPortionCandidate(input: Parameters<typeof prepareDropwiseNextPortionCommit>[0]) {
  return prepareDropwiseNextPortionCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: dropwiseParent(input).node_id,
    correlation: { unit_id: randomUUID(), communication_generation: randomUUID(), pico_request_id: 9, member_index: 1 } });
}

export async function dropwiseNextPortionRuntime(empty = false) {
  const env = await waterPositionRuntime(true, { z: 0, missing_versions: true, prepare_valve: true, syringe_position: 100, accepted_only: true },
    createDropwiseInspectionInput(empty ? "50" : "1151", empty ? "1" : "2"));
  let clock = env.current().now_ms;
  const options = { ...env.options, now: () => clock };
  const current = () => ({ ...env.current(), now_ms: clock });
  const setNow = (value: number) => { if (value < clock) throw new Error("Monotone clock required."); clock = value; };
  const tick = (elapsed = 1) => setNow(clock + elapsed);
  const inventories = () => env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!);
  const ping = () => env.command({ operation: NativeOperation.Ping, params: {} });
  const cursor = () => {
    const input = current(), parent = dropwiseParent(input), transfer = parent.transfer_progress;
    if (!transfer) throw new Error("Transfer required.");
    return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
      identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: transfer.node_id } };
  };
  const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
  async function commit(draft: Parameters<typeof env.writer.commit>[0]) {
    const result = await env.writer.commit(draft);
    if (result.status !== WriteStatus.Durable) throw new Error(`Durable commit required: ${JSON.stringify(result)}`);
    return result;
  }
  async function position(source: boolean, prepared: Readonly<{ commit_id: string; correlation: Readonly<{ operation_id: string }> }>, elapsed: number) {
    const actor = source ? new DropwiseSourcePositionExecutor(options) : new DropwiseTargetPositionExecutor(options);
    const query = source ? new DropwiseSourcePositionQueryExecutor(options) : new DropwiseTargetPositionQueryExecutor(options);
    let anchor = { position_operation_id: prepared.correlation.operation_id, position_commit_id: prepared.commit_id };
    for (let index = 0; index < 6; index++) {
      const transfer = dropwiseParent(current()).transfer_progress!;
      if (transfer.stage === TransferStage.Valve) return;
      await ping(); tick(elapsed);
      const advance = { ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
      const advanced = await actor.advance(advance);
      if (advanced.status === WaterPositionExecutionStatus.Succeeded) {
        anchor = { position_operation_id: advance.operation_id, position_commit_id: advance.commit_id }; continue;
      }
      if (advanced.status !== WaterPositionExecutionStatus.Rejected) throw new Error(`Position advance blocked: ${advanced.code}`);
      const device = current().device.value;
      if ((transfer.stage === TransferStage.Move && device.platform_version === null)
        || (transfer.stage !== TransferStage.Move && device.resources.Z.resource_version === null)) {
        const refresh = { ...cursor(), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} };
        const refreshed = await query.execute(refresh);
        if (refreshed.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Position refresh failed: ${refreshed.code}`);
        anchor = { position_operation_id: refresh.operation_id, position_commit_id: refresh.commit_id };
      }
      const move = request(), result = await actor.execute(move);
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Position motion failed: ${result.code}`);
      anchor = { position_operation_id: move.execution_identity.operation_id, position_commit_id: move.settle_commit_id };
    }
    throw new Error("Position did not reach valve.");
  }
  async function prepareTarget(elapsed = 1) {
    await ping(); tick(elapsed);
    const input = current(), prepared = prepareDropwiseTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(),
      parent_node_id: dropwiseParent(input).node_id, transfer_node_id: randomUUID(), correlation: {} });
    await commit(prepared); await position(false, prepared, elapsed); await ping(); tick(elapsed);
    const result = await new DropwiseDispenseValveExecutor(options).execute(request());
    if (result.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Dispense valve failed: ${result.code}`);
  }
  async function prepareSecond(elapsed = 1) {
    if (dropwiseParent(current()).stage === DropwiseStage.Source) {
      await ping(); tick(elapsed);
      const input = { ...current(), inventories: inventories() }, prepared = prepareDropwiseIntakeCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: dropwiseParent(input).node_id, transfer_node_id: randomUUID(), correlation: {} });
      await commit(prepared); await position(true, prepared, elapsed); await ping(); tick(elapsed);
      const valve = await new DropwiseIntakeValveExecutor(options).execute(request());
      if (valve.status !== WaterValveExecutionStatus.Succeeded) throw new Error(`Intake valve failed: ${valve.code}`);
      await ping(); tick(elapsed);
      const pump = await new DropwiseIntakePumpExecutor(options).execute(request());
      if (pump.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`Intake pump failed: ${pump.code}`);
      await ping(); tick(elapsed);
      const lift = await new DropwiseIntakeLiftExecutor(options).execute(request());
      if (lift.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Intake lift failed: ${lift.code}`);
    }
    await prepareTarget(elapsed);
  }
  try {
    await commit(prepareDropwiseInspectionCommit(current(), dropwiseInspectionIdentity()));
    await prepareTarget(); await ping(); tick();
    const pump = await new DropwiseDispensePumpExecutor(options).execute(request());
    if (pump.status !== WaterPumpExecutionStatus.Succeeded) throw new Error(`First dispense failed: ${pump.code}`);
    await ping(); tick();
    const lift = await new DropwiseDispenseLiftExecutor(options).execute(request());
    if (lift.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`First lift failed: ${lift.code}`);
    tick();
    const input = current(), parent = dropwiseParent(input);
    if (!parent.transfer_progress) throw new Error("Completed transfer required.");
    await commit(prepareDropwiseBatchFinishCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent.node_id,
      transfer_node_id: parent.transfer_progress.node_id, clean_node_id: null, correlation: {} }));
    return { ...env, options, current, request, setNow, tick, ping, inventories, prepareSecond };
  } catch (error) { await env.port.close(); throw error; }
}
