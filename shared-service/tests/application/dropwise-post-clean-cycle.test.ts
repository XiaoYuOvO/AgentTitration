import { describe, expect, it } from "vitest";
import { DropwiseStage } from "../../../contracts/src/action-progress.js";
import { CleanStage } from "../../../contracts/src/action-subprogress.js";
import { EntityKind } from "../../../contracts/src/common.js";
import { DeviceResource } from "../../../contracts/src/device.js";
import { DropwiseLifecycleOperation, DropwisePostCleanCycleDraftSchema } from "../../../contracts/src/dropwise-lifecycle-commit.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../contracts/src/physical-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { DeliveredPostCleanContext } from "../../src/application/actions/delivered-post-clean-context.js";
import { intakeDependencyVersions, parallelPumpDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { CleanCycleContext } from "../../src/application/tasks/cleaning/clean-cycle-context.js";
import { CleanWaitDecisionKind } from "../../src/application/tasks/cleaning/clean-wait.js";
import { DeliveredPostCleanCycleContext } from "../../src/application/tasks/cleaning/delivered-post-clean-cycle-context.js";
import { prepareDeliveredPostCleanCycleCommit } from "../../src/application/tasks/cleaning/delivered-post-clean-cycle.js";
import { DeliveredPostCleanIntakePumpReservation } from "../../src/application/tasks/cleaning/delivered-post-clean-intake-pump-transition.js";
import { adjustVolumeNl } from "../../src/domain/numeric.js";
import { fixtureId } from "../fixtures/action-context.js";
import { dropwiseParent } from "../fixtures/dropwise-next-portion.js";
import { createDropwisePostCleanCycleCandidate as fixture, createDropwisePostCleanCycleInput, dropwisePostCleanCycleIdentity, runPureDropwisePostCleanCycle } from "../fixtures/dropwise-post-clean-cycle.js";

type Input = ReturnType<typeof createDropwisePostCleanCycleInput>;
function stock(input: Input, id: string) {
  const inventory = input.inventories.find(entry => entry.value.source_id === id);
  if (!inventory || inventory.value.knowledge !== StateCertainty.Known) throw new Error("Known source inventory required.");
  return { ...inventory, value: inventory.value };
}
function finalPortion(input: Pick<Input, "task">) {
  const { clean_progress: _clean, dependency_versions: _dependencies, node_index: _index, ...portion } = dropwiseParent(input);
  return portion;
}

describe("滴加后置清洗循环交接候选", () => {
  it.each([false, true])("同源/独立来源=%s 真实首次 PAR 后只更新任务，捕获折为一份清洗液", independent => {
    const { input, candidate } = fixture(independent), before = structuredClone(input), parent = dropwiseParent(input);
    const context = DeliveredPostCleanCycleContext.create(input), task = candidate.changes[0].replacement, next = dropwiseParent({ task });
    const clean = stock(input, input.task.value.snapshot.bindings.syringe_clean);
    expect(context).toBeInstanceOf(CleanCycleContext);
    expect(DeliveredPostCleanContext.createCycle(input).progress).toEqual(parent);
    expect(parent.clean_progress).toMatchObject({ stage: CleanStage.PostLift, cycle_index: 0, cycle_count: 2, deadline_at: null });
    expect(parent.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(createValidator(DropwisePostCleanCycleDraftSchema)(candidate).valid).toBe(true);
    expect(candidate).toMatchObject({ event_type: JournalEventType.DropwiseLifecycleCommitted, input_event_ids: [], settlement_keys: [], payload: {
      operation: DropwiseLifecycleOperation.ContinuePostClean, action_result: null, device_id: input.device.entity_id, expected_device_version: input.device.version,
      inventory_id: clean.entity_id, expected_inventory_version: clean.version, parent_node_id: parent.node_id, clean_node_id: parent.clean_progress!.node_id, now_ms: input.now_ms } });
    expect(candidate.changes).toHaveLength(1); expect(candidate.changes[0].entity_kind).toBe(EntityKind.Task);
    expect(candidate.changes[0].expected_version).toBe(input.task.version);
    expect(next).toMatchObject({ stage: DropwiseStage.PostClean, completed: false, portion_index: 9, portion_steps: "3", portion_delivered_steps: "3", delivered_steps: "23",
      clean_progress: { ...parent.clean_progress, stage: CleanStage.IntakeValve, cycle_index: 1 } });
    expect(next.node_index).toBe(parent.node_index + 1); expect(task.version).toBe(input.task.version + 1);
    expect(task.value.task_version).toBe(input.task.value.task_version + 1); expect(task.value.progress_seq).toBe(input.task.value.progress_seq + 1);
    expect(next.dependency_versions.sources).toEqual(parent.dependency_versions.sources.filter(source => source.source_id === clean.value.source_id));
    expect(next.dependency_versions).toEqual(intakeDependencyVersions(input.device, next.dependency_versions.sources));
    expect(next.dependency_versions.resource_versions.WATER).toBeUndefined();
    expect(task.value.budgets).toEqual(input.task.value.budgets); expect(finalPortion({ task })).toEqual(finalPortion(input));
    expect(input).toEqual(before); expect(Object.isFrozen(task.value.progress)).toBe(true);
  });

  it.each([false, true])("同源/独立来源=%s 原阀、吸液、等待、排液阀、PAR 完成第二次，末次保持 PostLift", independent => {
    const { input, candidate } = fixture(independent), next = { ...input, task: candidate.changes[0].replacement };
    const cleanId = input.task.value.snapshot.bindings.syringe_clean, waterId = input.task.value.snapshot.bindings.water_pump;
    const clean = stock(input, cleanId), water = stock(input, waterId), startPosition = input.device.value.resources.SYRINGE.position.value;
    expect(() => DeliveredPostCleanContext.create(next)).toThrow();
    expect(DeliveredPostCleanContext.createIntake(next).progress.clean_progress?.cycle_index).toBe(1);
    const result = runPureDropwisePostCleanCycle(next), after = result.after, parent = dropwiseParent(after);
    expect(result.waiting).toMatchObject({ kind: CleanWaitDecisionKind.Waiting, remaining_ms: 1 });
    expect(DeliveredPostCleanContext.createFilled(result.filledInput).progress.clean_progress?.cycle_index).toBe(1);
    expect(DeliveredPostCleanContext.createParallel(result.parallelInput).progress.clean_progress?.cycle_index).toBe(1);
    expect(result.parallel.unit.command.params.members.map(member => member.params.delta_steps)).toEqual([-10000, 7000]);
    expect(parent.clean_progress).toMatchObject({ node_id: dropwiseParent(input).clean_progress!.node_id, stage: CleanStage.PostLift,
      cycle_index: 1, cycle_count: 2, deadline_at: null, pending_unit_id: null });
    expect(parent.dependency_versions.sources).toHaveLength(independent ? 2 : 1);
    expect(parent.dependency_versions).toEqual(parallelPumpDependencyVersions(after.device, parent.dependency_versions.sources));
    expect(stock(after, cleanId).value.remaining).toEqual(adjustVolumeNl(clean.value.remaining, { numerator: independent ? "250000" : "372500", denominator: "1" }, -1));
    if (independent) expect(stock(after, waterId).value.remaining).toEqual(adjustVolumeNl(water.value.remaining, { numerator: "122500", denominator: "1" }, -1));
    for (const id of new Set([cleanId, waterId])) expect(stock(after, id).value.reserved).toEqual({ numerator: "0", denominator: "1" });
    expect(after.device.value.resources.SYRINGE.position.value).toBe(startPosition);
    expect(after.device.value.resources.WATER.position.value).toBe(14000);
    for (const resource of [DeviceResource.X, DeviceResource.Y, DeviceResource.Z] as const) expect(after.device.value.resources[resource]).toEqual(input.device.value.resources[resource]);
    expect(after.device.value.liquid_path.syringe_contents).toMatchObject({ knowledge: StateCertainty.Known,
      value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } });
    expect(after.task.value.budgets).toEqual(input.task.value.budgets); expect(finalPortion(after)).toEqual(finalPortion(input));
    expect(() => prepareDeliveredPostCleanCycleCommit(after, dropwisePostCleanCycleIdentity(after))).toThrow();
    const stale = structuredClone(result.pumpInput), inventory = stale.inventories.find(entry => entry.entity_id === clean.entity_id)!;
    Reflect.set(inventory, "version", inventory.version + 1);
    expect(() => DeliveredPostCleanIntakePumpReservation.create(stale)).toThrow();
  });

  it("次数、阶段、最终份、预算、来源、依赖和物理安全失配均拒绝交接", () => {
    const mutations: ((input: Input) => unknown)[] = [
      input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_count", 3),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "cycle_index", 1),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "stage", CleanStage.ParallelDispense),
      input => Reflect.set(dropwiseParent(input).clean_progress!, "deadline_at", "1970-01-01T00:00:40.000Z"),
      input => Reflect.set(dropwiseParent(input), "portion_delivered_steps", "2"),
      input => Reflect.set(input.task.value.budgets[0]!, "used_steps", "22"),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents.value!, "volume_nl", { numerator: "1", denominator: "1" }),
      input => Reflect.set(input.device.value.liquid_path.syringe_contents, "knowledge", StateCertainty.Unknown),
      input => Reflect.set(input.device.value.resources.WATER.stopped, "value", false),
      input => Reflect.set(input.device.value.resources.Z.position, "value", 0),
      input => Reflect.set(input.device.value.armed, "value", false),
      input => Reflect.set(input.device.value, "unresolved_effects", [fixtureId(8290)]),
      input => Reflect.set(dropwiseParent(input).dependency_versions.resource_versions, "WATER", 999),
      input => Reflect.set(dropwiseParent(input).dependency_versions.sources[0]!, "source_version", 999),
      input => { const inventory = input.inventories.find(entry => entry.value.source_id === input.task.value.snapshot.bindings.syringe_clean)!; return Reflect.set(inventory, "version", inventory.version + 1); },
    ];
    for (const mutate of mutations) {
      const input = structuredClone(createDropwisePostCleanCycleInput(true)); expect(mutate(input)).toBe(true);
      expect(() => prepareDeliveredPostCleanCycleCommit(input, dropwisePostCleanCycleIdentity(input))).toThrow();
    }
    const input = createDropwisePostCleanCycleInput(), identity = dropwisePostCleanCycleIdentity(input);
    expect(() => prepareDeliveredPostCleanCycleCommit(input, { ...identity, parent_node_id: fixtureId(8291) })).toThrow();
    expect(() => prepareDeliveredPostCleanCycleCommit(input, { ...identity, clean_node_id: fixtureId(8292) })).toThrow();
  });
});
