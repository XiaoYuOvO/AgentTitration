import { randomUUID } from "node:crypto";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { DropwiseDispenseDriver } from "../../src/application/tasks/transfer/dropwise-dispense-driver.js";
import type { DropwiseDispenseExecutionRequest } from "../../src/application/tasks/transfer/dropwise-dispense-execution.js";
import { DropwiseIntakeDriver } from "../../src/application/tasks/transfer/dropwise-intake-driver.js";
import { prepareDropwiseIntakeCommit, prepareDropwiseTargetCommit } from "../../src/application/tasks/transfer/dropwise-lifecycle-draft.js";
import { WaterDispenseExecutionStatus } from "../../src/application/tasks/transfer/water-dispense-execution.js";
import { SendAuthorizationMode } from "../../src/ports/device.js";
import { dropwiseNextPortionRuntime, dropwiseParent, nextPortionCandidate } from "./dropwise-next-portion.js";
import { dropwiseTargetPositionRuntime } from "./dropwise-target-position-runtime.js";

type Environment = Pick<Awaited<ReturnType<typeof dropwiseTargetPositionRuntime>>,
  "files" | "codec" | "writer" | "policy" | "port" | "input" | "options" | "current" | "command" | "segment">;

function attach(env: Environment) {
  let clock = env.current().now_ms;
  const current = () => ({ ...env.current(), now_ms: clock });
  const setNow = (value: number) => {
    if (!Number.isSafeInteger(value) || value < clock) throw new Error("Monotone integer clock required.");
    clock = value;
  };
  const tick = (elapsed = 1) => setNow(clock + elapsed);
  const options = { ...env.options, snapshot_refs: { ...env.options.snapshot_refs }, now: () => clock, next_id: randomUUID };
  const request = (): DropwiseDispenseExecutionRequest => {
    const input = current(), parent = dropwiseParent(input), transfer = parent.transfer_progress;
    if (!transfer) throw new Error("Prepared transfer required.");
    return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
      identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: transfer.node_id }, correlation: { request_id: randomUUID() } };
  };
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
  async function prepareTarget() {
    const input = current();
    await commit(prepareDropwiseTargetCommit(input, { commit_id: randomUUID(), operation_id: randomUUID(),
      parent_node_id: dropwiseParent(input).node_id, transfer_node_id: randomUUID(), correlation: {} }));
    if (dropwiseParent(current()).transfer_progress?.stage !== TransferStage.Lift) throw new Error("Target/Lift required.");
  }
  async function prepareIntake() {
    const input = current();
    await commit(prepareDropwiseIntakeCommit({ ...input, inventories: inventories() }, { commit_id: randomUUID(), operation_id: randomUUID(),
      parent_node_id: dropwiseParent(input).node_id, transfer_node_id: randomUUID(), correlation: {} }));
    const result = await new DropwiseIntakeDriver(options).execute(request());
    if (result.status !== WaterDispenseExecutionStatus.Succeeded) throw new Error(`Intake driver failed: ${JSON.stringify(result)}`);
    return result;
  }
  resumeHeartbeat();
  return { ...env, current, options, request, inventories, setNow, tick, ping, pauseHeartbeat, resumeHeartbeat, close, commit, prepareTarget, prepareIntake };
}

function driver(env: ReturnType<typeof attach>) {
  return { ...env, driverOptions: env.options, driverRequest: env.request(), driver: new DropwiseDispenseDriver(env.options),
    offset: env.files.bytes.toString("utf8").trimEnd().split("\n").length };
}

export async function dropwiseDispenseDriverRuntime(completed_intake = false) {
  const env = attach(await dropwiseTargetPositionRuntime(completed_intake));
  try { await env.ping(); return driver(env); }
  catch (error) { await env.close(); throw error; }
}

export async function dropwiseNextDispenseDriverRuntime(empty = false) {
  const env = attach(await dropwiseNextPortionRuntime(empty));
  try {
    const interval = env.current();
    await env.commit(nextPortionCandidate(interval));
    if (!empty) await env.prepareTarget();
    await env.ping();
    return { ...env, interval, bindDriver: () => driver(env) };
  } catch (error) { await env.close(); throw error; }
}
