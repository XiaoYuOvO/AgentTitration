import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { createValidator } from "../../../contracts/src/validation.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import { PlanSummarySchema, SavedPlanSchema, type SavePlan, type QueryPlans } from "./inputs.js";

const summaryFields = "name, revision, updated_at, step_count";
const validateSummary = createValidator(PlanSummarySchema);
const validateSaved = createValidator(SavedPlanSchema);

export class PlanLibrary {
  constructor(private readonly directory: string) {}

  private use<T>(run: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(this.directory, "dsh-plans.sqlite"), { timeout: 3000 });
    try {
      db.exec("CREATE TABLE IF NOT EXISTS plans (name TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, step_count INTEGER NOT NULL, content TEXT NOT NULL)");
      return run(db);
    } finally { db.close(); }
  }

  save({ name, notes, expected_revision, move_list, initial_volumes_ml = {} }: SavePlan) {
    const summary = { name, revision: expected_revision + 1, updated_at: new Date().toISOString(), step_count: move_list.length };
    const content = JSON.stringify({ notes, move_list, initial_volumes_ml });
    return this.use(db => {
      const result = expected_revision === 0
        ? db.prepare("INSERT INTO plans VALUES (?, 1, ?, ?, ?) ON CONFLICT(name) DO NOTHING")
          .run(name, summary.updated_at, summary.step_count, content)
        : db.prepare("UPDATE plans SET revision=revision+1, updated_at=?, step_count=?, content=? WHERE name=? AND revision=?")
          .run(summary.updated_at, summary.step_count, content, name, expected_revision);
      if (!result.changes) throw new DshClientError(DshClientCode.PlanRevisionConflict);
      return summary;
    });
  }

  query({ name, after = "", limit = 20 }: QueryPlans) {
    return this.use(db => {
      if (name !== undefined) {
        const row = db.prepare(`SELECT ${summaryFields}, content FROM plans WHERE name=?`).get(name);
        if (!row) throw new DshClientError(DshClientCode.PlanNotFound);
        const { content, ...summary } = row;
        const saved = validateSaved({ ...summary, ...JSON.parse(String(content)) });
        if (!saved.valid) throw new DshClientError(DshClientCode.InvalidPlanRecord);
        return saved.value;
      }
      const rows = db.prepare(`SELECT ${summaryFields} FROM plans WHERE name>? ORDER BY name LIMIT ?`).all(after, limit + 1);
      const items = rows.slice(0, limit).map(row => {
        const summary = validateSummary(row);
        if (!summary.valid) throw new DshClientError(DshClientCode.InvalidPlanRecord);
        return summary.value;
      });
      return { items, next_after: rows.length > limit ? items.at(-1)!.name : null };
    });
  }
}
