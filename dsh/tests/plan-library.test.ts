import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { ActionType } from "../../contracts/src/plan.js";
import { DshClientCode } from "../src/service-client-error.js";
import { PlanLibrary } from "../src/plans/library.js";

it("独立客户端重开草稿、分页并拒绝覆盖更新的修订", async () => {
  const directory = await mkdtemp(join(tmpdir(), "dsh-plan-test-"));
  try {
    const agent = new PlanLibrary(directory), panel = new PlanLibrary(directory);
    const draft = { name: "A", expected_revision: 0, notes: "混匀", initial_volumes_ml: { "0": 0 },
      move_list: [{ action: ActionType.Water as const, target_tube: 0, volume_ml: 0.6 }] };
    expect(agent.save(draft).revision).toBe(1);
    expect(panel.query({ name: "A" })).toMatchObject({ move_list: draft.move_list, revision: 1 });
    expect(() => panel.save(draft)).toThrow(DshClientCode.PlanRevisionConflict);
    panel.save({ ...draft, expected_revision: 1, notes: "已复核" });
    expect(() => agent.save({ ...draft, expected_revision: 1 })).toThrow(DshClientCode.PlanRevisionConflict);
    agent.save({ ...draft, name: "B" });
    expect(agent.query({ limit: 1 })).toMatchObject({ items: [{ name: "A", revision: 2 }], next_after: "A" });
    expect(panel.query({ after: "A" })).toMatchObject({ items: [{ name: "B" }], next_after: null });
  } finally { await rm(directory, { recursive: true, force: true }); }
});
