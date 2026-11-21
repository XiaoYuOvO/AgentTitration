import { randomUUID } from "node:crypto";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { NativeOperation } from "../../../contracts/src/device.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { TransferPositionDecisionKind } from "../../src/application/actions/position-motion.js";
import { TitrationSourcePositionContext } from "../../src/application/actions/titration-source-position.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { TitrationIntakePumpExecutor } from "../../src/application/tasks/primitives/intake-pump-executors.js";
import { TitrationIntakeValveExecutor } from "../../src/application/tasks/primitives/valve-executors.js";
import { TitrationSourcePositionExecutor, TitrationSourcePositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { WaterPumpExecutionStatus } from "../../src/application/tasks/primitives/water-pump-execution.js";
import { WaterValveExecutionStatus } from "../../src/application/tasks/primitives/water-valve-execution.js";
import { refillWriteInput, titrationRefillRuntime } from "./titration-refill-runtime.js";
import { visionObservationViews } from "./vision-ready-observation.js";
import type { VisionObservationJournal } from "./vision-ready-observation.js";

type Runtime = Awaited<ReturnType<typeof titrationRefillRuntime>>;
export type RefillTargetPrefix = Readonly<{ bytes: Buffer; current: ReturnType<typeof visionObservationViews> }>;
export function refillTargetParent(task: ReturnType<typeof visionObservationViews>["task"]) {
  const progress = task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || !progress.transfer_progress) throw new Error("Actual refill transfer required.");
  return progress;
}
export function refillTargetCursor(env: Pick<VisionObservationJournal, "current">) {
  const task = env.current().task, progress = refillTargetParent(task);
  return { task_id: task.entity_id, expected_task_version: task.value.task_version, identity: {
    action_id: progress.action_id, action_index: progress.action_index, node_id: progress.transfer_progress!.node_id,
    vision_session_id: progress.vision_session_id,
  } };
}
export function refillTargetExecutionRequest(env: Pick<VisionObservationJournal, "current">) {
  return { ...refillTargetCursor(env), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() },
    reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} };
}
export function captureRefillTarget(env: VisionObservationJournal): RefillTargetPrefix {
  return { bytes: Buffer.from(env.files.bytes), current: visionObservationViews(env) };
}
export function refillTargetInventories(prefix: RefillTargetPrefix) {
  return prefix.current.inventories.map(inventory => {
    if (!inventory) throw new Error("Actual refill inventory required.");
    return inventory;
  });
}
export function refillTargetInput(prefix: RefillTargetPrefix) {
  return { task: prefix.current.task, device: prefix.current.device, inventories: refillTargetInventories(prefix),
    now_ms: Math.max(Date.now(), Date.parse(prefix.current.task.value.updated_at)),
    execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() } };
}
export function refillTargetPreparationIdentity(prefix: RefillTargetPrefix) {
  return { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: refillTargetParent(prefix.current.task).node_id,
    transfer_node_id: randomUUID(), correlation: {} };
}
async function completeRefillSource(env: Runtime) {
  const before_source = captureRefillTarget(env), source_prefixes = new Map<TransferStage, RefillTargetPrefix>();
  const identity = refillWriteInput(env);
  if ((await env.writer.startTitrationRefill(env.session, env.binding_id, identity)).status !== WriteStatus.Durable)
    throw new Error("Durable public refill preparation required.");
  const options = { ...env.options, store: env.writer }, position = new TitrationSourcePositionExecutor(options);
  const query = new TitrationSourcePositionQueryExecutor(options);
  let anchor = { position_operation_id: identity.operation_id, position_commit_id: identity.commit_id };
  for (const stage of [TransferStage.Lift, TransferStage.Move, TransferStage.Lower] as const) {
    await env.command({ operation: NativeOperation.Ping, params: {} });
    const current = env.current(), missing = stage === TransferStage.Move ? current.device.value.platform_version === null
      : current.device.value.resources.Z.resource_version === null;
    if (missing) {
      const request = { ...refillTargetCursor(env), unit_id: randomUUID(), operation_id: randomUUID(), commit_id: randomUUID(), ...anchor, correlation: {} };
      if ((await query.execute(request)).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Fresh refill source query required.");
    }
    source_prefixes.set(stage, captureRefillTarget(env));
    const decision = TitrationSourcePositionContext.create(env.current()).decide();
    if (decision.kind === TransferPositionDecisionKind.Advance) {
      const request = { ...refillTargetCursor(env), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} };
      if ((await position.advance(request)).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Real refill source advance required.");
      anchor = { position_operation_id: request.operation_id, position_commit_id: request.commit_id };
    } else {
      const request = refillTargetExecutionRequest(env);
      if ((await position.execute(request)).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Real refill source motion required.");
      anchor = { position_operation_id: request.execution_identity.operation_id, position_commit_id: request.settle_commit_id };
    }
  }
  await env.command({ operation: NativeOperation.Ping, params: {} });
  source_prefixes.set(TransferStage.Valve, captureRefillTarget(env));
  if ((await new TitrationIntakeValveExecutor(options).execute(refillTargetExecutionRequest(env))).status !== WaterValveExecutionStatus.Succeeded)
    throw new Error("Real refill intake valve required.");
  await env.command({ operation: NativeOperation.Ping, params: {} });
  source_prefixes.set(TransferStage.Pump, captureRefillTarget(env));
  if ((await new TitrationIntakePumpExecutor(options).execute(refillTargetExecutionRequest(env))).status !== WaterPumpExecutionStatus.Succeeded)
    throw new Error("Real refill intake pump required.");
  await env.command({ operation: NativeOperation.Ping, params: {} });
  source_prefixes.set(TransferStage.LiftAfter, captureRefillTarget(env));
  if ((await new TitrationIntakeLiftExecutor(options).execute(refillTargetExecutionRequest(env))).status !== WaterPositionExecutionStatus.Succeeded)
    throw new Error("Real refill safety lift required.");
  source_prefixes.set(TransferStage.Done, captureRefillTarget(env));
  return { before_source, source_prefixes, source_identity: identity };
}
export async function titrationRefillTargetRuntime() {
  const env = await titrationRefillRuntime();
  try { return { ...env, ...await completeRefillSource(env) }; }
  catch (error) { env.session.release(env.binding_id); await env.port.close(); throw error; }
}
