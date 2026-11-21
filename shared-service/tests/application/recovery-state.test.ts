import { describe, expect, it } from "vitest";
import { EntityKind } from "../../../contracts/src/common.js";
import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../contracts/src/device-results.js";
import { PhysicalBasis, StateCertainty, PhysicalUnknownReason } from "../../../contracts/src/physical-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { SimulationEntityChangeSchema } from "../../../contracts/src/simulation-commit.js";
import { PauseReason, TaskAllowedOperation, TaskStatus } from "../../../contracts/src/task-state.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { prepareSimulationRecovery } from "../../src/application/recovery/prepare-recovery.js";
import { RecoveryPreparationCode, RecoveryPreparationError } from "../../src/application/recovery/recovery-types.js";
import { reserveUvTask } from "../../src/application/tasks/actions/uv-task-reserve.js";
import { createActionContext, fixtureId } from "../fixtures/action-context.js";

const event_id = fixtureId(1001), operation_id = fixtureId(1002), validChange = createValidator(SimulationEntityChangeSchema);
function reservedInput() {
  const base = createActionContext(2000), declaration = fixtureId(205);
  const known = <T>(value: T) => ({ knowledge: StateCertainty.Known as const, value, basis: PhysicalBasis.OperatorDeclared,
    evidence_ids: [declaration], device_state_version: 1, candidate: null, unknown_reason: null });
  const calibration = base.task.value.snapshot.calibrations.UV;
  const task = { ...base.task, value: { ...base.task.value, status: TaskStatus.Accepted as const, started_at: null,
    plan: { move_list: [{ action: ActionType.Uv as const, volume_ml: 0.00875 }], initial_volumes_ml: {} },
    budgets: [{ action_id: fixtureId(201), action_index: 0, budget_nl: "8750", used_steps: "0", reserved_steps: "0",
      calibration_id: calibration.calibration_id, calibration_version: calibration.version }] } };
  const device = { ...base.device, value: { ...base.device.value, protocol_state_version: 4, comm_state: CommunicationState.Synced as const,
    communication_generation: fixtureId(1003), armed: known(true), mode: MotionMode.Idle as const,
    resources: { ...base.device.value.resources, UV: { resource_version: 2, reference: known(ReferenceKind.Manual as const),
      position: known(0), board_position: known(0), stopped: known(true), counter_source: CounterSource.Command as const } },
    capabilities: { ...base.device.value.capabilities, UV: known(true) } } };
  const reserve = reserveUvTask({ ...base, task, device, execution_identity: { operation_id, unit_id: fixtureId(1004), pause_id: fixtureId(1005) } },
    { action_id: fixtureId(201), action_index: 0, node_id: fixtureId(202) });
  return { recovery_event_id: event_id, now_ms: 3000, device: reserve.changes[1].replacement, tasks: [reserve.changes[0].replacement],
    inventories: base.inventories.map(inventory => inventory.entity_id === reserve.changes[2].entity_id ? reserve.changes[2].replacement : inventory) };
}
describe("模拟恢复状态候选", () => {
  it("中断在途UV，保留500步预算与8750nl来源预留", () => {
    const input = reservedInput(), before = structuredClone(input), result = prepareSimulationRecovery(input);
    expect(result.changes).toHaveLength(3);
    expect(result.interrupted_task_ids).toEqual([input.tasks[0]!.entity_id]);
    expect(result.unresolved_operation_ids).toEqual([operation_id]);
    const task = result.changes.find(change => change.entity_kind === EntityKind.Task)?.replacement;
    expect(task?.value).toMatchObject({ status: TaskStatus.Interrupted, task_version: 3, progress_seq: 1,
      finished_at: "1970-01-01T00:00:03.000Z", inflight_unit: { operation_id }, budgets: [{ used_steps: "0", reserved_steps: "500" }] });
    const inventory = result.changes.find(change => change.entity_kind === EntityKind.Inventory)?.replacement;
    expect(inventory?.value).toMatchObject({ knowledge: StateCertainty.Unknown, remaining: null,
      reserved: { numerator: "8750", denominator: "1" }, candidate: { remaining: { numerator: "100000000", denominator: "1" } },
      unresolved_effects: [operation_id] });
    const device = result.changes.find(change => change.entity_kind === EntityKind.Device)?.replacement;
    expect(device?.value).toMatchObject({ communication_generation: null, protocol_state_version: null, mode: null,
      comm_state: CommunicationState.Unsynced, device_state_version: 3, armed: { knowledge: StateCertainty.Unknown, candidate: { value: true } },
      resources: { UV: { resource_version: null, reference: { knowledge: StateCertainty.Unknown, candidate: { value: ReferenceKind.Manual } },
        position: { unknown_reason: PhysicalUnknownReason.OperationUnknown, candidate: { value: 0 } } } },
      liquid_path: { knowledge: StateCertainty.Unknown, skip_basis: null, invalidated_by: { event_id } }, unresolved_effects: [operation_id] });
    expect(result.changes.every(change => validChange(change).valid)).toBe(true);
    expect(input).toEqual(before);
  });
  it("等待暂停转为中断，清空允许操作并保留终态任务", () => {
    const base = createActionContext(), paused: typeof base.task = { ...base.task, value: { ...base.task.value, status: TaskStatus.Paused,
      pause: { pause_id: fixtureId(1010), action_id: fixtureId(201), locked: false, reason: PauseReason.ManualPause,
        required_items: [], reconciliation_id: null, allowed_operations: [TaskAllowedOperation.Resume, TaskAllowedOperation.Cancel] } } };
    const terminal = { ...base.task, entity_id: fixtureId(1011), value: { ...base.task.value, task_id: fixtureId(1011), status: TaskStatus.Succeeded,
      updated_at: "1970-01-01T00:00:01.000Z", finished_at: "1970-01-01T00:00:01.000Z" } };
    const result = prepareSimulationRecovery({ recovery_event_id: event_id, now_ms: 2000, device: base.device, tasks: [terminal, paused], inventories: base.inventories });
    const changes = result.changes.filter(change => change.entity_kind === EntityKind.Task);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.replacement.value).toMatchObject({ status: TaskStatus.Interrupted, progress_seq: 0, pause: { allowed_operations: [] } });
    expect(result.changes).toHaveLength(2);
    expect(terminal.value.status).toBe(TaskStatus.Succeeded);
  });
  it("已中断的历史单元不会重新引入已处置操作", () => {
    const input = reservedInput();
    input.tasks = input.tasks.map(task => ({ ...task, value: { ...task.value, status: TaskStatus.Interrupted, finished_at: task.value.updated_at } }));
    input.inventories = input.inventories.map(inventory => ({ ...inventory, value: { ...inventory.value, reserved: { numerator: "0", denominator: "1" } } }));
    const result = prepareSimulationRecovery(input);
    expect(result.unresolved_operation_ids).toEqual([]);
    expect(result.interrupted_task_ids).toEqual([]);
    expect(result.changes).toHaveLength(1);
  });
  it("已有未知占用和旧候选在再次恢复时保留", () => {
    const input = reservedInput(), first = prepareSimulationRecovery(input);
    const device = first.changes.find(change => change.entity_kind === EntityKind.Device)!.replacement;
    const task = first.changes.find(change => change.entity_kind === EntityKind.Task)!.replacement;
    const inventory = first.changes.find(change => change.entity_kind === EntityKind.Inventory)!.replacement;
    const second = prepareSimulationRecovery({ ...input, recovery_event_id: fixtureId(1012), device, tasks: [task],
      inventories: input.inventories.map(item => item.entity_id === inventory.entity_id ? inventory : item) });
    expect(second.unresolved_operation_ids).toEqual([operation_id]);
    const saved = second.changes.find(change => change.entity_kind === EntityKind.Inventory)?.replacement;
    expect(saved?.value).toMatchObject({ knowledge: StateCertainty.Unknown, candidate: inventory.value.candidate,
      reserved: { numerator: "8750", denominator: "1" }, unresolved_effects: [operation_id] });
  });
  it("输入在返回后变化不改变原候选", () => {
    const input = reservedInput(), result = prepareSimulationRecovery(input);
    input.device = { ...input.device, version: 99 };
    expect(result.changes[0]?.expected_version).toBe(2);
    expect(result.changes[0]?.replacement.version).toBe(3);
  });
  it("缺失受影响来源时拒绝构造", () => {
    const input = reservedInput(); input.inventories = [];
    expect(() => prepareSimulationRecovery(input)).toThrowError(new RecoveryPreparationError(RecoveryPreparationCode.MissingSource,
      "An unresolved source effect has no matching inventory."));
  });
  it("版本耗尽时拒绝构造", () => {
    const input = reservedInput(); input.device = { ...input.device, version: Number.MAX_SAFE_INTEGER };
    expect(() => prepareSimulationRecovery(input)).toThrowError(RecoveryPreparationError);
  });
  it("时钟回退时终态时间不早于原更新时间", () => {
    const input = reservedInput(); input.now_ms = 1000;
    const result = prepareSimulationRecovery(input), task = result.changes.find(change => change.entity_kind === EntityKind.Task)?.replacement;
    expect(result.recovered_at).toBe("1970-01-01T00:00:01.000Z");
    expect(task?.value.finished_at).toBe(input.tasks[0]!.value.updated_at);
  });
});
