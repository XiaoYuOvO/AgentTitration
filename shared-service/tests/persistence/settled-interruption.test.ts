import { expect, it } from "vitest";
import { TaskStatus } from "../../../contracts/src/task-state.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import type { SimulationBusinessEntity } from "../../../contracts/src/simulation-commit.js";
import { ReconciliationCaseLedger } from "../../src/infrastructure/persistence/reconciliation-case-ledger.js";
import { createAddTargetContext } from "../fixtures/add-target.js";
import { fixtureId } from "../fixtures/action-context.js";

it.each(["0", "1"])("取液结算后中断，目标预算预留 %s 步", reserved_steps => {
  const { task, device } = createAddTargetContext();
  const interrupted = { ...task, value: { ...task.value, status: TaskStatus.Interrupted,
    budgets: task.value.budgets.map(budget => ({ ...budget, reserved_steps })) } };
  const entities = new Map<string, SimulationBusinessEntity>([
    ["task/" + task.entity_id, interrupted], ["device/" + device.entity_id, device],
  ]);
  const ledger = new ReconciliationCaseLedger(), receipt = { event_id: fixtureId(7200), record_seq: 1,
    record_hash: "a".repeat(64), storage_epoch: 1, segment_id: fixtureId(7201) };
  ledger.remember(entities, receipt);
  const input = { reconciliation_id: receipt.event_id, expected_reconciliation_version: 1,
    expected_device_state_version: device.value.device_state_version, observations: [], finalize: true as const,
    reason: "结束中断任务", authorization_source: "测试授权" };
  if (reserved_steps === "1") {
    expect(ledger.check(input, entities, new Map(), fixtureId(7202))).toBe(ApiErrorCode.PreconditionFailed);
    return;
  }
  const commit = ledger.prepare(input, entities, new Map(), fixtureId(7202));
  expect(commit).toBeTypeOf("function");
  expect(commit!(receipt, task.value.updated_at)).toBeNull();
  expect(ledger.isResolvedTask(task.entity_id)).toBe(true);
});
