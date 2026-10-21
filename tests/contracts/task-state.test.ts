import { describe, expect, it } from "vitest";
import { ActiveTaskStatusSchema, TaskPauseSchema, TaskStatusSchema, TerminalTaskStatusSchema } from "../../contracts/src/task-state.js";
import { createValidator } from "../../contracts/src/validation.js";

const id = "00000000-0000-4000-8000-000000000001";
const pause = { pause_id: id, action_id: id, reason: "manual_pause", locked: false,
  required_items: [], allowed_operations: ["resume", "cancel"], reconciliation_id: null };
const check = createValidator(TaskPauseSchema);

describe("任务状态与暂停处置", () => {
  it("9 个状态明确分开未结束与终态", () => {
    const all = createValidator(TaskStatusSchema);
    const active = createValidator(ActiveTaskStatusSchema);
    const terminal = createValidator(TerminalTaskStatusSchema);
    for (const status of ["accepted", "running", "pausing", "paused", "cancelling"]) {
      expect(all(status).valid).toBe(true);
      expect(active(status).valid).toBe(true);
      expect(terminal(status).valid).toBe(false);
    }
    for (const status of ["succeeded", "cancelled", "failed", "interrupted"]) {
      expect(all(status).valid).toBe(true);
      expect(active(status).valid).toBe(false);
      expect(terminal(status).valid).toBe(true);
    }
    expect(all("stopped").valid).toBe(false);
  });

  it("锁定和预算耗尽不能通过普通恢复", () => {
    expect(check(pause).valid).toBe(true);
    const locked = { ...pause, locked: true, reason: "device_unknown", allowed_operations: ["cancel", "reconcile"] };
    const budget = { ...pause, reason: "budget_exhausted", allowed_operations: ["cancel", "revise_budget"] };
    expect(check(locked).valid).toBe(true);
    expect(check(budget).valid).toBe(true);
    expect(check({ ...locked, allowed_operations: ["resume"] }).valid).toBe(false);
    expect(check({ ...locked, allowed_operations: ["revise_budget"] }).valid).toBe(false);
    expect(check({ ...budget, allowed_operations: ["resume"] }).valid).toBe(false);
    expect(check({ ...pause, allowed_operations: ["cancel", "cancel"] }).valid).toBe(false);
    expect(check({ ...pause, allowed_operations: [] }).valid).toBe(true);
  });

  it("处置项使用闭合身份，不接收任意观测内容", () => {
    const required_items = [
      { kind: "budget_revision", action_id: id, plan_revision: 1 },
      { kind: "vision_ready", vision_session_id: id },
      { kind: "reconciliation", reconciliation_id: id, item_ids: [id] },
      { kind: "device_ready" }, { kind: "storage_verification" },
    ];
    expect(check({ ...pause, required_items }).valid).toBe(true);
    for (const item of [{ kind: "vision_ready" }, { kind: "device_ready", stopped: true },
      { kind: "budget_revision", action_id: id, plan_revision: 0 }, { kind: "unknown" }]) {
      expect(check({ ...pause, required_items: [item] }).valid).toBe(false);
    }
    expect(check({ ...pause, reason: "unknown" }).valid).toBe(false);
    expect(check({ ...pause, token: "unexpected" }).valid).toBe(false);
  });
});
