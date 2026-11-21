import { createHash, randomUUID } from "node:crypto";
import { CleanStage, TransferLocationKind } from "../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseBatchFinish } from "../../src/application/tasks/transfer/dropwise-batch-finish.js";
import { DeliveredPostCleanPositionExecutor, DeliveredPostCleanPositionQueryExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import type { DeliveredPostCleanPositionAdvanceRequest, DeliveredPostCleanPositionExecutionRequest, DeliveredPostCleanPositionQueryRequest } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus as Status } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseBatchFinishInput } from "./dropwise-batch-finish.js";
import { dropwiseCompletionRuntime } from "./dropwise-completion.js";
import type { DropwiseCompletionInitial } from "./dropwise-completion.js";
import { dropwiseParent } from "./dropwise-next-portion.js";

export function createDropwisePostCleanPositionInput(stage = CleanStage.Inspect, completed_intake = false) {
  const input = createDropwiseBatchFinishInput(completed_intake, pump => {
    const parent = dropwiseParent(pump), transfer = parent.transfer_progress, path = pump.device.value.liquid_path;
    if (!transfer || path.knowledge !== StateCertainty.Known) throw new Error("Prepared final pump required.");
    Object.assign(parent, { portion_index: 9, portion_steps: "3", portion_delivered_steps: "0", delivered_steps: "20",
      deadline_at: new Date(pump.now_ms).toISOString() });
    Object.assign(transfer, { selected_steps: "3", confirmed_steps: "0" });
    Object.assign(pump.task.value.budgets[0]!, { used_steps: "20", reserved_steps: "3" });
    Reflect.set(path.syringe_contents.value, "volume_nl", { numerator: "75", denominator: "1" });
  });
  Reflect.set(input.task.value.plan.move_list[0]!, "post_clean_count", 2);
  const { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
  const waste = { ...snapshot.layout.waste_positions[0]!, waste_id: fixtureId(7901), x: 7.4 };
  const content = { ...snapshot, layout: { ...snapshot.layout, waste_positions: [...snapshot.layout.waste_positions, waste] },
    actions: { ...snapshot.actions, post_clean: { ...snapshot.actions.post_clean, waste_id: waste.waste_id } } };
  Reflect.set(input.task.value, "snapshot", { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") });
  const task = prepareDropwiseBatchFinish(input, fixtureId(7900)).changes[0].replacement;
  const result = structuredClone({ ...input, task, now_ms: 30000 }), parent = dropwiseParent(result);
  if (!parent.clean_progress) throw new Error("Final post-clean required.");
  const definition = ValidatedTaskDefinition.create(result.task);
  if (!definition) throw new Error("Fixed post-clean task required.");
  const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: waste.waste_id });
  Reflect.set(parent.clean_progress, "stage", stage);
  Reflect.set(result.device.value, "platform_version", 4);
  if (stage === CleanStage.Lower) {
    Reflect.set(result.device.value.resources.X.position, "value", target.x_steps);
    Reflect.set(result.device.value.resources.Y.position, "value", target.y_steps);
  }
  Reflect.set(parent, "dependency_versions", intakeDependencyVersions(result.device, parent.dependency_versions.sources));
  return result;
}

export async function dropwisePostCleanPositionRuntime(syringe_position = 100, initial: DropwiseCompletionInitial = {}) {
  const env = await dropwiseCompletionRuntime(false, false, 2, syringe_position, initial);
  try {
    const position = new DeliveredPostCleanPositionExecutor(env.options), query = new DeliveredPostCleanPositionQueryExecutor(env.options);
    let anchor = { position_operation_id: "", position_commit_id: "" };
    const cursor = () => {
      const input = env.current(), parent = dropwiseParent(input);
      if (!parent.clean_progress) throw new Error("Post-clean child required.");
      return { task_id: input.task.entity_id, expected_task_version: input.task.value.task_version,
        identity: { action_id: parent.action_id, action_index: parent.action_index, node_id: parent.clean_progress.node_id } };
    };
    const request = (): DeliveredPostCleanPositionExecutionRequest => ({ ...cursor(),
      execution_identity: { unit_id: randomUUID(), operation_id: randomUUID() }, reserve_commit_id: randomUUID(), settle_commit_id: randomUUID(), correlation: {} });
    const advanceRequest = (): DeliveredPostCleanPositionAdvanceRequest => ({ ...cursor(), operation_id: randomUUID(), commit_id: randomUUID(), correlation: {} });
    const queryRequest = (): DeliveredPostCleanPositionQueryRequest => ({ ...advanceRequest(), unit_id: randomUUID(), ...anchor });
    async function advance() {
      const value = advanceRequest(), result = await position.advance(value);
      if (result.status !== Status.Succeeded) throw new Error(`Post-clean advance failed: ${result.code}`);
      anchor = { position_operation_id: value.operation_id, position_commit_id: value.commit_id };
    }
    async function motion() {
      const value = request(), result = await position.execute(value);
      if (result.status !== Status.Succeeded) throw new Error(`Post-clean motion failed: ${result.code}`);
      anchor = { position_operation_id: value.execution_identity.operation_id, position_commit_id: value.settle_commit_id };
    }
    return { ...env, position, query, request, advanceRequest, queryRequest, advance, motion };
  } catch (error) { await env.close(); throw error; }
}
