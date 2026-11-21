import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { AddLifecycleOperation } from "../../../contracts/src/add-lifecycle-commit.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { preparePreCleanCycleCommit } from "../../src/application/tasks/cleaning/pre-clean-cycle.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { createCleanLiftAfterContext } from "../fixtures/clean-lift-after.js";

function parent(input: ReturnType<typeof createCleanLiftAfterContext>) {
  const progress = input.task.value.progress;
  if (progress?.action !== ActionType.Add || progress.completed || !progress.clean_progress) throw new Error("Pre-clean required.");
  return progress;
}
function fixture(independent = false) {
  const input = structuredClone(createCleanLiftAfterContext(independent)), { content_hash: _hash, ...snapshot } = input.task.value.snapshot;
  const content = { ...snapshot, actions: { ...snapshot.actions, pre_clean: { ...snapshot.actions.pre_clean, cycles: 3 } } };
  Reflect.set(input.task.value, "snapshot", { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") });
  Reflect.set(parent(input).clean_progress!, "cycle_count", 3);
  return { input, identity: { commit_id: randomUUID(), operation_id: randomUUID(), parent_node_id: parent(input).node_id,
    clean_node_id: parent(input).clean_progress!.node_id, correlation: {} } };
}
describe("前置多循环交接", () => {
  it.each([false, true])("来源独立=%s，仅更新任务并保留清洗库存捕获", independent => {
    const { input, identity } = fixture(independent), before = structuredClone(input), draft = preparePreCleanCycleCommit(input, identity);
    expect(draft.payload.operation).toBe(AddLifecycleOperation.ContinuePreClean); expect(draft.changes).toHaveLength(1);
    expect(draft.changes[0].replacement.value).toMatchObject({ budgets: input.task.value.budgets, progress: { stage: AddStage.PreClean, delivered_steps: "0",
      clean_progress: { stage: CleanStage.IntakeValve, cycle_index: 1, cycle_count: 3, node_id: identity.clean_node_id, deadline_at: null } } });
    expect(draft.changes[0].replacement.value.progress?.dependency_versions.sources).toEqual(parent(input).dependency_versions.sources.filter(source => source.source_id === input.task.value.snapshot.bindings.syringe_clean));
    expect(input).toEqual(before); expect(Object.isFrozen(draft.changes[0].replacement.value.progress)).toBe(true);
  });
  it("末次、已用预算和非空内容拒绝中间交接", () => {
    for (const mutate of [(input: ReturnType<typeof createCleanLiftAfterContext>) => Reflect.set(parent(input).clean_progress!, "cycle_index", 2),
      (input: ReturnType<typeof createCleanLiftAfterContext>) => Reflect.set(input.task.value.budgets[0]!, "used_steps", "1"),
      (input: ReturnType<typeof createCleanLiftAfterContext>) => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" })]) {
      const { input, identity } = fixture(); mutate(input); expect(() => preparePreCleanCycleCommit(input, identity)).toThrow();
    }
  });
  it("清洗库存版本失配拒绝交接", () => {
    const { input, identity } = fixture(), inventory = input.inventories.find(entry => entry.entity_id === input.task.value.snapshot.bindings.syringe_clean)!;
    Reflect.set(inventory, "version", inventory.version + 1); expect(() => preparePreCleanCycleCommit(input, identity)).toThrow();
  });
});
