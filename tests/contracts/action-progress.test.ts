import { describe, expect, it } from "vitest";
import { CleanProgressSchema, DependencyVersionsSchema, TransferProgressSchema } from "../../contracts/src/action-subprogress.js";
import { createValidator } from "../../contracts/src/validation.js";
import { ActionProgressSchema, AddProgressSchema, CleanActionProgressSchema, DropwiseProgressSchema, ShakeProgressSchema, StartupProgressSchema, TitrationProgressSchema, UvProgressSchema, WaitProgressSchema, WaterProgressSchema } from "../../contracts/src/action-progress.js";

const id = "00000000-0000-4000-8000-000000000001";
const dependencies = {
  device_state_version: null, resource_versions: {}, platform_version: null,
  valve_version: null, liquid_path_version: null, sources: [],
};
const clean = {
  strategy: "pre", stage: "intake_valve", cycle_index: 0, cycle_count: 1,
  waste_id: id, deadline_at: null, node_id: id, pending_unit_id: null,
};
const transfer = {
  stage: "pump", direction: "dispense", location: { kind: "target", tube_id: 0 },
  selected_steps: "9007199254740993", confirmed_steps: "0", source_id: id,
  batch_id: null, calibration_id: id, calibration_version: 1, node_id: id, pending_unit_id: id,
};

describe("动作依赖与组合子进度", () => {
  it("允许启动前没有依赖，保存设备与实时库存的独立版本", () => {
    const check = createValidator(DependencyVersionsSchema);
    expect(check(dependencies).valid).toBe(true);
    expect(check({ ...dependencies, resource_versions: { SYRINGE: 1 }, sources: [{
      source_id: id, batch_id: null, source_version: 2, inventory_id: id, inventory_version: 3,
    }] }).valid).toBe(true);
    expect(check({ ...dependencies, device_state_version: 0 }).valid).toBe(false);
    expect(check({ ...dependencies, resource_versions: { ANY: 1 } }).valid).toBe(false);
  });

  it("清洗保留稳定节点和在途身份，拒绝混入取排液阶段", () => {
    const check = createValidator(CleanProgressSchema);
    expect(check(clean).valid).toBe(true);
    expect(check({ ...clean, stage: "pump" }).valid).toBe(false);
    expect(check({ ...clean, cycle_count: 0 }).valid).toBe(false);
    expect(check({ ...clean, deadline_at: "2026-10-11T12:00:00" }).valid).toBe(false);
  });

  it("按位置判别字段，并用精确字符串区分选定量和确认量", () => {
    const check = createValidator(TransferProgressSchema);
    expect(check(transfer).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "source", source_id: id } }).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "waste", waste_id: id } }).valid).toBe(true);
    expect(check({ ...transfer, location: { kind: "target", source_id: id } }).valid).toBe(false);
    expect(check({ ...transfer, confirmed_steps: 0 }).valid).toBe(false);
    expect(check({ ...transfer, selected_steps: "1\n" }).valid).toBe(false);
  });
});

const baseProgress = {
  schema_version: 1, action_id: id, action_index: 0, node_id: id, node_index: 0,
  dependency_versions: dependencies, pending_unit_id: null, completed: false,
};

describe("启动、等待和振荡进度", () => {
  it("保存启动所需资源，拒绝将任意管理对象当作参考资源", () => {
    const check = createValidator(StartupProgressSchema);
    const value = { ...baseProgress, action: "start", stage: "reference", required_resources: ["X", "Z"], resource_index: 0, board_index: 0 };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, required_resources: ["VALVE"] }).valid).toBe(false);
    expect(check({ ...value, required_resources: ["X", "X"] }).valid).toBe(false);
  });

  it("等待保持已保存截止点，完成标记与阶段一致", () => {
    const check = createValidator(WaitProgressSchema);
    const value = { ...baseProgress, action: "wait", stage: "waiting", deadline_at: "2026-10-11T12:00:00Z" };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, completed: true }).valid).toBe(false);
    expect(check({ ...value, stage: "done" }).valid).toBe(false);
    expect(check({ ...value, stage: "done", completed: true }).valid).toBe(true);
    expect(check({ ...value, deadline_at: 1000 }).valid).toBe(false);
  });

  it("振荡逐阶段保存往返次数，拒绝其他动作的阶段", () => {
    const check = createValidator(ShakeProgressSchema);
    const value = { ...baseProgress, action: "shake", stage: "return", cycle_index: 0, cycle_count: 2, deadline_at: null };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, stage: "aspirate" }).valid).toBe(false);
    expect(check({ ...value, cycle_count: 0 }).valid).toBe(false);
  });
});

describe("清洗、UV 和加水进度", () => {
  it("独立清洗复用清洗子进度，并保存废液位与共同字段", () => {
    const check = createValidator(CleanActionProgressSchema);
    const value = { ...baseProgress, ...clean, action: "clean", strategy: "standalone" };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, waste_id: null }).valid).toBe(false);
    expect(check({ ...value, stage: "done" }).valid).toBe(true);
    expect(check({ ...value, stage: "done", completed: true }).valid).toBe(true);
  });

  it("UV 独立保存请求与确认量，不接受数字代替精确字符串", () => {
    const check = createValidator(UvProgressSchema);
    const value = { ...baseProgress, action: "uv", stage: "pump", total_steps: "1000", confirmed_steps: "0" };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, confirmed_steps: 0 }).valid).toBe(false);
    expect(check({ ...value, stage: "parallel_dispense" }).valid).toBe(false);
  });

  it("加水保存批次和当前取排液节点，整体完成前仍保留子进度", () => {
    const check = createValidator(WaterProgressSchema);
    const value = { ...baseProgress, action: "water", stage: "dispense", total_steps: "1000", delivered_steps: "200",
      batch_index: 1, batch_steps: "800", transfer_progress: transfer };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, batch_steps: "-1" }).valid).toBe(false);
    expect(check({ ...value, transfer_progress: { ...transfer, stage: "done" } }).valid).toBe(true);
    expect(check({ ...value, completed: true }).valid).toBe(false);
  });
});

describe("添加与滴加的组合进度", () => {
  it("添加独立保存当前批次及清洗子节点", () => {
    const check = createValidator(AddProgressSchema);
    const value = { ...baseProgress, action: "add", stage: "pre_clean", total_steps: "8000", delivered_steps: "0",
      batch_index: 0, batch_steps: "4000", transfer_progress: null, clean_progress: clean };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, clean_progress: { ...clean, stage: "done" } }).valid).toBe(true);
    expect(check({ ...value, completed: true }).valid).toBe(false);
    expect(check({ ...value, stage: "interval" }).valid).toBe(false);
  });

  it("滴加分别保存整动作、当前份和容量批次的进度", () => {
    const check = createValidator(DropwiseProgressSchema);
    const value = { ...baseProgress, action: "dropwise", stage: "interval", total_steps: "8000", delivered_steps: "1600",
      portion_index: 1, portion_steps: "800", portion_delivered_steps: "800", batch_index: 0,
      deadline_at: "2026-10-11T12:00:00Z", clean_progress: null, transfer_progress: null };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, portion_delivered_steps: 800 }).valid).toBe(false);
    expect(check({ ...value, portion_steps: ["800"] }).valid).toBe(false);
    expect(check({ ...value, stage: "done", completed: true }).valid).toBe(true);
  });
});

const titration = {
  ...baseProgress, action: "titrate", stage: "vision", vision_session_id: id, dose_epoch: id, plan_revision: 1,
  budget_nl: "1000000", used_steps: "0", reserved_steps: "0", active_segment: null,
  refill_request: null, final_review: null, endpoint: null, refill_stage: null, clean_progress: null, transfer_progress: null,
};

describe("滴定窗口与补取进度", () => {
  it("窗口关闭后在途段仍保留原窗口身份", () => {
    const check = createValidator(TitrationProgressSchema);
    expect(check(titration).valid).toBe(true);
    const active_segment = { request_id: id, logical_operation_id: id, operation_id: id, unit_id: id,
      dose_epoch: id, reserved_steps: "100", phase: "stopping" };
    expect(check({ ...titration, dose_epoch: null, active_segment }).valid).toBe(true);
    expect(check({ ...titration, active_segment: { ...active_segment, phase: "queued" } }).valid).toBe(false);
    expect(check({ ...titration, dose_epoch: 1 }).valid).toBe(false);
  });

  it("触发补取的请求没有设备单元身份", () => {
    const check = createValidator(TitrationProgressSchema);
    const refill_request = { request_id: id, logical_operation_id: id, dose_epoch: id, phase: "refilling" };
    const value = { ...titration, stage: "refill", dose_epoch: null, refill_request, refill_stage: "lower_source" };
    expect(check(value).valid).toBe(true);
    expect(check({ ...value, refill_request: { ...refill_request, unit_id: id } }).valid).toBe(false);
    expect(check({ ...value, refill_stage: "refilling" }).valid).toBe(false);
  });

  it("最终判断保存有界期限，结论和计量状态分别表达", () => {
    const check = createValidator(TitrationProgressSchema);
    const final_review = { final_review_id: id, progress_seq: 2, deadline_at: "2026-10-11T12:00:00Z", conclusion: null };
    expect(check({ ...titration, stage: "final_review", dose_epoch: null, final_review }).valid).toBe(true);
    expect(check({ ...titration, final_review: { ...final_review, deadline_at: null } }).valid).toBe(false);
    expect(check({ ...titration, endpoint: { conclusion: "completed", event_id: id, vision_session_id: id, plan_revision: 1, binding_id: id } }).valid).toBe(true);
    expect(check({ ...titration, budget_nl: 1000000 }).valid).toBe(false);
  });
});

const validateProgress = createValidator(ActionProgressSchema);
const batch = { total_steps: "1000", delivered_steps: "0", batch_index: 0, batch_steps: "1000", transfer_progress: null };
const initialProgress = [
  { ...baseProgress, action: "start", stage: "inspect", required_resources: [], resource_index: 0, board_index: 0 },
  { ...baseProgress, ...batch, action: "add", stage: "inspect", clean_progress: null },
  { ...baseProgress, action: "dropwise", stage: "inspect", total_steps: "1000", delivered_steps: "0", portion_index: 0,
    portion_steps: "100", portion_delivered_steps: "0", batch_index: 0, deadline_at: null, clean_progress: null, transfer_progress: null },
  titration,
  { ...baseProgress, ...clean, action: "clean" },
  { ...baseProgress, ...batch, action: "water", stage: "inspect" },
  { ...baseProgress, action: "uv", stage: "inspect", total_steps: "1000", confirmed_steps: "0" },
  { ...baseProgress, action: "shake", stage: "inspect", cycle_index: 0, cycle_count: 1, deadline_at: null },
  { ...baseProgress, action: "wait", stage: "waiting", deadline_at: null },
];

describe("9 类动作进度联合", () => {
  it.each(initialProgress)("按 action 和完成阶段闭合校验：$action", (value) => {
    expect(validateProgress(value).valid).toBe(true);
    expect(validateProgress({ ...value, stage: "done", completed: false }).valid).toBe(value.action === "clean");
    expect(validateProgress({ ...value, stage: "done", completed: true }).valid).toBe(true);
  });

  it("不能通过更改动作名借用另一动作的进度形状", () => {
    expect(validateProgress({ ...baseProgress, action: "add", stage: "inspect", deadline_at: null }).valid).toBe(false);
    expect(validateProgress({ ...titration, action: "wait", stage: "waiting" }).valid).toBe(false);
  });
});
