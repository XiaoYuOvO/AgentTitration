import { describe, expect, it } from "vitest";
import { ActionDecisionKind } from "../../../contracts/src/action-decision.js";
import { AddStage } from "../../../contracts/src/action-progress.js";
import { CleanStage, CleanStrategy } from "../../../contracts/src/action-subprogress.js";
import { CleanSkipBasisKind, LiquidPathInvalidationReason } from "../../../contracts/src/liquid-path.js";
import type { LiquidPath } from "../../../contracts/src/liquid-path.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SourceContainerKind } from "../../../contracts/src/sources.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import type { ActionContext } from "../../src/application/actions/core/index.js";
import { ActionDecisionRegistry, ActionRegistryError } from "../../src/application/actions/decision/index.js";
import {
  AddInspectionContext, AddInspectionError, initialAddProgress, AddInspectionDecisionKind, inspectAdd,
} from "../../src/application/actions/add/index.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const parentId = fixtureId(202), cleanId = fixtureId(230), eventId = fixtureId(240);
const known = <T>(value: T) => ({ knowledge: StateCertainty.Known, value, basis: PhysicalBasis.CommandDerived,
  evidence_ids: [eventId], device_state_version: 1, candidate: null, unknown_reason: null } as const);
function context(): ActionContext {
  const base = createActionContext(), snapshot = base.task.value.snapshot;
  const task: ActionContext["task"] = { ...base.task, value: { ...base.task.value,
    plan: { move_list: [{ action: ActionType.Add, source: { x: 0, y: 0, depth_z: 1 }, volume_ml: 0.0025, target_tube: 0, post_clean_count: 2 }], initial_volumes_ml: { "0": 0 } },
    snapshot: { ...snapshot, actions: { ...snapshot.actions, pre_clean: { ...snapshot.actions.pre_clean, cycles: 2 } } } } };
  const definition = ValidatedTaskDefinition.create(task); if (!definition) throw new Error("Fixed add unavailable.");
  return { ...base, task: { ...task, value: { ...task.value, progress: initialAddProgress(definition, 0, parentId) } },
    device: { ...base.device, value: { ...base.device.value, resources: { ...base.device.value.resources,
      SYRINGE: { ...base.device.value.resources.SYRINGE, resource_version: 4 } },
      liquid_path: { ...base.device.value.liquid_path, knowledge: StateCertainty.Known,
        syringe_contents: known({ volume_nl: { numerator: "0", denominator: "7" }, source_id: null, batch_id: null }),
        valve: { valve_version: 3, output_us: known(1500) }, evidence_ids: [eventId] } } } };
}
function pathOf(input: ActionContext) {
  const path = input.device.value.liquid_path; if (path.knowledge !== StateCertainty.Known) throw new Error("Known path required."); return path;
}
function withPath(input: ActionContext, path: LiquidPath): ActionContext { return { ...input, device: { ...input.device, value: { ...input.device.value, liquid_path: path } } }; }
function sameSource(input = context()): ActionContext {
  const path = pathOf(input), layout = input.task.value.snapshot.layout;
  return withPath(input, { ...path, last_source: { source_id: fixtureId(41), batch_id: fixtureId(51), layout_id: layout.layout_id, layout_version: layout.version },
    skip_basis: { kind: CleanSkipBasisKind.SameSource, liquid_path_version: path.version, evidence_ids: [eventId], source_id: fixtureId(41), batch_id: fixtureId(51), action: ActionType.Add } });
}
function advance(input: ActionContext) {
  const result = inspectAdd(input, cleanId); expect(result.kind).toBe(AddInspectionDecisionKind.Advance);
  if (result.kind !== AddInspectionDecisionKind.Advance) throw new Error("Advance required."); return result.next_progress;
}
describe("添加检查与前置清洗选择", () => {
  it("量化初始进度，默认前置清洗使用固定策略且保持原输入", () => {
    const input = context(), before = structuredClone(input), progress = advance(input);
    expect(input.task.value.progress).toMatchObject({ stage: AddStage.Inspect, total_steps: "100", delivered_steps: "0", clean_progress: null });
    expect(progress).toMatchObject({ stage: AddStage.PreClean, node_index: 1, total_steps: "100", transfer_progress: null,
      clean_progress: { strategy: CleanStrategy.Pre, stage: CleanStage.Inspect, cycle_index: 0, cycle_count: 2, waste_id: fixtureId(32), node_id: cleanId, pending_unit_id: null, deadline_at: null },
      dependency_versions: { device_state_version: 1, resource_versions: { SYRINGE: 4 }, valve_version: 3, liquid_path_version: 1 } });
    expect(input).toEqual(before); expect(Object.isFrozen(progress.clean_progress)).toBe(true);
    expect(() => new ActionDecisionRegistry().resolve(ActionType.Add)).toThrow(ActionRegistryError);
  });
  it("同来源及同批次依据跳过前置清洗，保留后置次数", () => {
    const input = sameSource(), before = structuredClone(input);
    expect(advance(input)).toMatchObject({ stage: AddStage.Source, clean_progress: null, node_index: 1 });
    expect(input.task.value.plan.move_list[0]).toMatchObject({ post_clean_count: 2 }); expect(input).toEqual(before);
  });
  it("独立清洗仅在事件、版本、固定快照和循环数均匹配时可复用", () => {
    const input = context(), path = pathOf(input);
    const basis = { kind: CleanSkipBasisKind.StandaloneCleanCompleted, action: ActionType.Clean, liquid_path_version: path.version,
      snapshot_hash: input.task.value.snapshot.content_hash, cycle_count: 2, evidence_ids: [eventId] } as const;
    const clean = { ...path, skip_basis: basis, last_completed_action: { action: ActionType.Clean, action_id: fixtureId(250), event_id: eventId } } as const;
    expect(advance(withPath(input, clean)).stage).toBe(AddStage.Source);
    for (const stale of [{ ...clean, skip_basis: null }, { ...clean, version: path.version + 1 }, { ...clean, evidence_ids: [] },
      { ...clean, last_completed_action: { ...clean.last_completed_action, event_id: fixtureId(251) } },
      { ...clean, skip_basis: { ...basis, cycle_count: 1 } }, { ...clean, skip_basis: { ...basis, snapshot_hash: "f".repeat(64) } }])
      expect(advance(withPath(input, stale)).stage).toBe(AddStage.PreClean);
  });
  it("完整加水依据允许新来源跳过前置清洗", () => {
    const input = context(), path = pathOf(input);
    expect(advance(withPath(input, { ...path, last_completed_action: { action: ActionType.Water, action_id: fixtureId(250), event_id: eventId },
      skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: path.version, evidence_ids: [eventId], source_id: null, batch_id: null, action: ActionType.Water } })))
      .toMatchObject({ stage: AddStage.Source, clean_progress: null });
  });
  it("来源批次、布局、液路版本及失效记录变化时选择清洗", () => {
    const input = sameSource(), path = pathOf(input), basis = path.skip_basis, last = path.last_source;
    if (basis?.kind !== CleanSkipBasisKind.SameSource || !last) throw new Error("Same source required.");
    const paths: LiquidPath[] = [
      { ...path, last_source: { ...last, batch_id: fixtureId(251) } },
      { ...path, last_source: { ...last, layout_version: last.layout_version + 1 } },
      { ...path, skip_basis: { ...basis, liquid_path_version: path.version + 1 } },
      { ...path, invalidated_by: { operation_id: null, event_id: fixtureId(252), reason: LiquidPathInvalidationReason.ExternalOperation } },
      { ...path, evidence_ids: [fixtureId(253)] },
    ];
    for (const changed of paths) expect(advance(withPath(input, changed)).stage).toBe(AddStage.PreClean);
    const snapshot = input.task.value.snapshot;
    expect(advance({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot,
      sources: snapshot.sources.map(source => source.source_id === fixtureId(41) ? { ...source, batch_id: fixtureId(254) } : source) } } } }).stage).toBe(AddStage.PreClean);
  });
  it.each([[ActionType.Wait, eventId], [ActionType.Water, fixtureId(255)]])("%s 类别或完成事件不匹配时选择清洗", (action, completion_id) => {
    const input = context(), path = pathOf(input);
    expect(advance(withPath(input, { ...path, last_completed_action: { action, action_id: fixtureId(250), event_id: completion_id },
      skip_basis: { kind: CleanSkipBasisKind.WaterCompleted, liquid_path_version: path.version, evidence_ids: [eventId], source_id: null, batch_id: null, action: ActionType.Water } })).stage).toBe(AddStage.PreClean);
  });
  it("不足一个脉冲的非零余液仍要求暂停", () => {
    const input = sameSource(), path = pathOf(input);
    expect(inspectAdd(withPath(input, { ...path, syringe_contents: known({ ...path.syringe_contents.value, volume_nl: { numerator: "1", denominator: "1000" } }) }), cleanId))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false, next_progress: input.task.value.progress });
  });
  it("恢复候选中的空值不能替代未知余量，未决影响同样锁定", () => {
    const input = context(), path = pathOf(input), contents = path.syringe_contents;
    const unknown: LiquidPath = { ...path, knowledge: StateCertainty.Unknown, syringe_contents: { knowledge: StateCertainty.Unknown, value: null, basis: null,
      evidence_ids: [], device_state_version: 1, unknown_reason: PhysicalUnknownReason.RecoveryRequired,
      candidate: { value: contents.value, basis: contents.basis, evidence_ids: contents.evidence_ids, device_state_version: contents.device_state_version } } };
    expect(inspectAdd(withPath(input, unknown), cleanId)).toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
    expect(inspectAdd({ ...input, device: { ...input.device, value: { ...input.device.value, unresolved_effects: [fixtureId(260)] } } }, cleanId))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.DeviceUnknown, locked: true });
  });
  it("阀输出未知且针筒已知为空时选择前置清洗", () => {
    const input = sameSource(), path = pathOf(input), output = createActionContext().device.value.liquid_path.valve.output_us;
    if (output.knowledge !== StateCertainty.Unknown) throw new Error("Unknown output required.");
    const changed = withPath(input, { ...path, knowledge: StateCertainty.Unknown, valve: { valve_version: null, output_us: output } });
    expect(advance(changed)).toMatchObject({ stage: AddStage.PreClean, clean_progress: { strategy: CleanStrategy.Pre } });
  });
  it("同孔换瓶后使用唯一的活跃来源", () => {
    const input = context(), snapshot = input.task.value.snapshot, source = snapshot.sources[0]!;
    const sources = [{ ...source, active: false, source_id: fixtureId(674) }, ...snapshot.sources];
    expect(advance({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, sources } } } }).action).toBe(ActionType.Add);
  });
  it("停用或重复网格来源阻止阶段推进", () => {
    const input = context(), snapshot = input.task.value.snapshot, source = snapshot.sources[0];
    if (source?.kind !== SourceContainerKind.Grid) throw new Error("Grid required.");
    for (const sources of [snapshot.sources.map(entry => entry === source ? { ...source, active: false } : entry), [...snapshot.sources, source]]) {
      expect(inspectAdd({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, sources } } } }, cleanId))
        .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.SourceUnavailable, locked: false });
    }
  });
  it("废液位缺失时暂停，固定任务及进度损坏时抛领域错误", () => {
    const input = context(), snapshot = input.task.value.snapshot, progress = input.task.value.progress;
    const definition = ValidatedTaskDefinition.create(input.task); if (!definition || progress?.action !== ActionType.Add) throw new Error("Add required.");
    expect(inspectAdd({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, layout: { ...snapshot.layout, waste_positions: [] } } } } }, cleanId))
      .toMatchObject({ kind: ActionDecisionKind.Pause, reason: PauseReason.PreconditionFailed, locked: false });
    expect(() => inspectAdd(input, parentId)).toThrow(AddInspectionError);
    expect(() => inspectAdd({ ...input, task: { ...input.task, value: { ...input.task.value, progress: { ...progress, delivered_steps: "1" } } } }, cleanId)).toThrow(AddInspectionError);
    expect(() => inspectAdd({ ...input, task: { ...input.task, value: { ...input.task.value, snapshot: { ...snapshot, config_version: 2 } } } }, cleanId, definition)).toThrow(AddInspectionError);
  });
  it("专用上下文隔离调用方修改并深冻结设备依据", () => {
    const input = context(), checked = AddInspectionContext.create(input, cleanId);
    Reflect.set(input.device.value, "unresolved_effects", [fixtureId(270)]);
    expect(checked.device.value.unresolved_effects).toEqual([]); expect(Object.isFrozen(checked.device.value.liquid_path.syringe_contents)).toBe(true);
  });
});
