import { createHash, randomUUID } from "node:crypto";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { DropwiseDispenseDriver } from "../../src/application/tasks/transfer/dropwise-dispense-driver.js";
import { DropwiseDispenseExecutionStatus } from "../../src/application/tasks/transfer/dropwise-dispense-execution.js";
import type { DropwiseDispenseExecutionRequest } from "../../src/application/tasks/transfer/dropwise-dispense-execution.js";
import { prepareDropwiseBatchFinish } from "../../src/application/tasks/transfer/dropwise-batch-finish.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { prepareDropwiseBatchFinishCommit, prepareDropwiseTargetCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { createDropwiseBatchFinishInput } from "./dropwise-batch-finish.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";
import { dropwiseParent, nextPortionCandidate } from "./dropwise-next-portion.js";
import { waterPositionRuntime } from "./water-position-runtime.js";

export function completionIdentity(input: Parameters<typeof dropwiseParent>[0]) {
  return { commit_id: randomUUID(), operation_id: randomUUID(), completion_event_id: randomUUID(),
    parent_node_id: dropwiseParent(input).node_id, correlation: {} };
}

export function createDropwiseCompletionInput(numerator = "0", denominator = "1", completed_intake = false) {
  const input = createDropwiseBatchFinishInput(completed_intake, pump => {
    const parent = dropwiseParent(pump), transfer = parent.transfer_progress, path = pump.device.value.liquid_path;
    if (!transfer || path.knowledge !== StateCertainty.Known) throw new Error("Prepared final pump required.");
    Object.assign(parent, { portion_index: 9, portion_steps: "3", portion_delivered_steps: "0", delivered_steps: "20",
      deadline_at: new Date(pump.now_ms).toISOString() });
    Object.assign(transfer, { selected_steps: "3", confirmed_steps: "0" });
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
    Reflect.set(path.syringe_contents.value, "volume_nl", {
      numerator: (75n * BigInt(denominator) + BigInt(numerator)).toString(), denominator,
    });
  });
  const finished = prepareDropwiseBatchFinish(input, null);
  return structuredClone({ ...input, task: finished.changes[0].replacement, now_ms: 30000 });
}

export type DropwiseCompletionInitial = Readonly<{ water_position?: number; water_source_id?: string }>;

export async function dropwiseCompletionRuntime(remainder = false, following_wait = false, post_clean_count = 0, syringe_position = 100, initial: DropwiseCompletionInitial = {}) {
  const seed = createDropwiseInspectionInput(remainder ? "1151" : "575", remainder ? "2" : "1");
  Reflect.set(seed.task.value.plan.move_list[0]!, "post_clean_count", post_clean_count);
  if (initial.water_source_id !== undefined) {
    const { content_hash: _hash, ...snapshot } = seed.task.value.snapshot;
    const content = { ...snapshot, bindings: { ...snapshot.bindings, water_pump: initial.water_source_id } };
    Reflect.set(seed.task.value, "snapshot", { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") });
  }
  const env = await waterPositionRuntime(true, { z: 0, missing_versions: true, prepare_valve: true, syringe_position,
    ...(initial.water_position === undefined ? {} : { water_position: initial.water_position }), accepted_only: true, following_wait }, seed);
  let clock = env.current().now_ms;
  const current = () => ({ ...env.current(), now_ms: clock });
  const setNow = (value: number) => {
    if (!Number.isSafeInteger(value) || value < clock) throw new Error("Monotone integer clock required.");
    clock = value;
  };
  const options = { ...env.options, now: () => clock, next_id: randomUUID };
  const inventories = () => env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!);
  const ping = () => env.command({ operation: NativeOperation.Ping, params: {} });
  let pending: Promise<void> | null = null, failure: unknown = null, timer: ReturnType<typeof setInterval> | null = null;
  function resumeHeartbeat() {
    if (timer !== null) return;
    timer = setInterval(() => {
      if (pending !== null || failure !== null || env.policy.authorization().mode !== SendAuthorizationMode.Normal) return;
      pending = ping().then(() => {}).catch((error: unknown) => { failure = error; }).finally(() => { pending = null; });
    }, 500);
  }
  async function pauseHeartbeat() {
    if (timer !== null) clearInterval(timer);
    timer = null; await pending;
    if (failure !== null && env.policy.authorization().mode === SendAuthorizationMode.Normal) throw failure;
  }
  async function close() { try { await pauseHeartbeat(); } finally { await env.port.close(); } }
  async function commit(draft: Parameters<typeof env.writer.commit>[0]) {
    const result = await env.writer.commit(draft);
    if (result.status !== WriteStatus.Durable) throw new Error(`Durable commit required: ${JSON.stringify(result)}`);
    return result;
  }
  const request = (): DropwiseDispenseExecutionRequest => {
    const input = current(), parent = dropwiseParent(input), transfer = parent.transfer_progress;
    if (!transfer) throw new Error("Prepared target transfer required.");
    return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
      identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: transfer.node_id }, correlation: {} };
  };
  const initial_inventories = inventories();
  resumeHeartbeat();
  try {
    await commit(prepareDropwiseInspectionCommit(current(), dropwiseInspectionIdentity()));
    const inspection = current();
    if (dropwiseParent(inspection).stage !== DropwiseStage.Target) throw new Error("Trusted full-volume reuse required.");
    const portions: { portion_index: number; selected_steps: string; delivered_steps: string }[] = [];
    for (let index = 0; index < 10; index += 1) {
      const input = current(), parent = dropwiseParent(input);
      if (parent.portion_index !== index) throw new Error("Sequential real portions required.");
      await commit(prepareDropwiseTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: parent.node_id, transfer_node_id: randomUUID(), correlation: {} }));
      const driver = new DropwiseDispenseDriver(options);
      let result = await driver.execute(request());
      if (result.status === DropwiseDispenseExecutionStatus.Waiting) {
        setNow(Date.parse(result.deadline_at));
        result = await driver.execute(request());
      }
      if (result.status !== DropwiseDispenseExecutionStatus.Succeeded) throw new Error(`Dispense required: ${JSON.stringify(result)}`);
      const pumped = current(), delivered = dropwiseParent(pumped), transfer = delivered.transfer_progress;
      if (!transfer) throw new Error("Completed real transfer required.");
      portions.push({ portion_index: delivered.portion_index, selected_steps: transfer.selected_steps, delivered_steps: delivered.delivered_steps });
      await commit(prepareDropwiseBatchFinishCommit(pumped, { commit_id: randomUUID(), operation_id: randomUUID(),
        parent_node_id: delivered.node_id, transfer_node_id: transfer.node_id,
        clean_node_id: index === 9 && post_clean_count > 0 ? randomUUID() : null, correlation: {} }));
      if (dropwiseParent(current()).stage === DropwiseStage.Interval) await commit(nextPortionCandidate(current()));
    }
    if (dropwiseParent(current()).stage !== DropwiseStage.PostClean) throw new Error("Final PostClean required.");
    await pauseHeartbeat();
    return { ...env, options, current, setNow, request, inventories, initial_inventories, inspection, portions,
      ping, pauseHeartbeat, resumeHeartbeat, close };
  } catch (error) { await close(); throw error; }
}
