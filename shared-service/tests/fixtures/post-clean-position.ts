import { createHash, randomUUID } from "node:crypto";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { waterPositionRuntime } from "./water-position-runtime.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareAddBatchFinish } from "../../src/application/tasks/transfer/add-batch-finish.js";
import { prepareAddBatchFinishCommit } from "../../src/application/tasks/transfer/add-lifecycle-draft.js";
import { PostCleanPositionExecutor, PostCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createAddBatchFinishContext, addBatchFinishRuntime } from "./add-batch-finish.js";

export function createPostCleanPositionContext(stage = CleanStage.Inspect) {
  const base = createAddBatchFinishContext(), { content_hash: _hash, ...snapshot } = base.task.value.snapshot;
  const waste = { ...snapshot.layout.waste_positions[0]!, waste_id: fixtureId(7501), x: 7.4 };
  const content = { ...snapshot, layout: { ...snapshot.layout, waste_positions: [...snapshot.layout.waste_positions, waste] },
    actions: { ...snapshot.actions, post_clean: { ...snapshot.actions.post_clean, waste_id: waste.waste_id } } };
  const configured = { ...base, task: { ...base.task, value: { ...base.task.value, snapshot: { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") } } } };
  const task = prepareAddBatchFinish(configured, fixtureId(7500)).changes[0].replacement, parent = task.value.progress;
  if (parent?.action !== ActionType.Add || parent.completed || !parent.clean_progress) throw new Error("Post-clean required.");
  const definition = ValidatedTaskDefinition.create(task); if (!definition) throw new Error("Fixed post-clean task required.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: waste.waste_id }), resources = base.device.value.resources;
  const at = (axis: typeof resources.X, value: number) => { if (axis.position.knowledge !== StateCertainty.Known) throw new Error("Known axis required.");
    return { ...axis, position: { ...axis.position, value } }; };
  const positioned = { ...base.device, value: { ...base.device.value, platform_version: 4 } };
  const device = stage === CleanStage.Lower ? { ...positioned, value: { ...positioned.value, resources: { ...resources,
    X: at(resources.X, target.x_steps), Y: at(resources.Y, target.y_steps) } } } : positioned;
  return { ...configured, device, task: { ...task, value: { ...task.value, progress: { ...parent, clean_progress: { ...parent.clean_progress, stage },
    dependency_versions: intakeDependencyVersions(device, parent.dependency_versions.sources) } } }, now_ms: 30000 };
}
export async function postCleanPositionRuntime(seed?: ActionContext) {
  const env = seed ? await waterPositionRuntime(true, { z: 0, prepare_valve: true, syringe_position: 0, water_position: 0 }, seed) : await addBatchFinishRuntime();
  try {
    if (!seed) {
      const input = env.current(), parent = input.task.value.progress;
      if (parent?.action !== ActionType.Add || parent.completed || !parent.transfer_progress) throw new Error("Completed add batch required.");
      const draft = prepareAddBatchFinishCommit(input, { parent_node_id: parent.node_id, transfer_node_id: parent.transfer_progress.node_id,
        clean_node_id: randomUUID(), commit_id: randomUUID(), operation_id: randomUUID(), correlation: {} });
      if ((await env.writer.commit(draft)).status !== WriteStatus.Durable) throw new Error("Post-clean preparation required.");
    }
    const position = new PostCleanPositionExecutor(env.options), query = new PostCleanPositionQueryExecutor(env.options);
    let anchor = { position_operation_id: "", position_commit_id: "" };
    const cursor = () => {
      const task = env.current().task, progress = task.value.progress;
      if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Post-clean required.");
      return { task_id: task.entity_id, expected_task_version: task.value.task_version,
        identity: { action_id: progress.action_id, action_index: progress.action_index, node_id: progress.clean_progress.node_id } };
    };
    const request = () => ({ ...cursor(), execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = () => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = () => ({ ...advanceRequest(), unit_id: randomUUID(), ...anchor });
    async function advance() { const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== Status.Succeeded) throw new Error(`Post-clean advance failed: ${result.code}`); anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id }; }
    async function motion() { const value = request(), result = await position.execute(value);
      if (result.status !== Status.Succeeded) throw new Error(`Post-clean motion failed: ${result.code}`); anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id }; }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.port.close(); throw error; }
}
