import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Type, type Static } from "@sinclair/typebox";
import { CleanInlet } from "../../../contracts/src/plan-analysis.js";
import { Uuid } from "../../../contracts/src/common.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { SavedPlanSchema, type SavePlan } from "./inputs.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import type { planningBudget } from "./planning-view.js";

export type RunKey = Pick<SavePlan, "name"> & { revision: number; run_number: number };
const ml = Type.String();
const Snapshot = Type.Object({ plan: SavedPlanSchema, budget: Type.Object({
  tubes: Type.Array(Type.Object({ tube: Type.Integer(), initial_ml: ml, added_ml: ml, maximum_ml: ml, capacity_ml: ml })),
  water_to_tubes_ml: Type.Optional(ml), missing_clean_inlets: Type.Optional(Type.Array(Type.Enum(CleanInlet))),
}), mock: Type.Optional(Type.Boolean()) });
const validate = createValidator(Type.Object({ request_id: Uuid, instance: Uuid, task_id: Type.Union([Uuid, Type.Null()]), ...Snapshot.properties }));
function read(row: Record<string, unknown> | undefined) {
  if (!row) return undefined;
  const value = validate({ request_id: row.request_id, instance: row.instance, task_id: row.task_id, ...JSON.parse(String(row.snapshot)) });
  if (!value.valid) throw new DshClientError(DshClientCode.InvalidPlanRecord);
  return { ...value.value, mock: value.value.mock ?? true };
}
export class RunLibrary {
  constructor(private readonly directory: string) {}
  private use<T>(fn: (db: DatabaseSync) => T) {
    const db = new DatabaseSync(join(this.directory, "dsh-plans.sqlite"), { timeout: 3000 });
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS experiment_runs (
        name TEXT NOT NULL, revision INTEGER NOT NULL, run_number INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE,
        instance TEXT NOT NULL, task_id TEXT UNIQUE, snapshot TEXT NOT NULL, PRIMARY KEY(name,revision,run_number))`);
      db.exec("CREATE TABLE IF NOT EXISTS experiment_run_sends (request_id TEXT PRIMARY KEY, outstanding INTEGER NOT NULL)");
      return fn(db);
    } finally { db.close(); }
  }
  find(key: RunKey) {
    return this.use(db => read(db.prepare("SELECT * FROM experiment_runs WHERE name=? AND revision=? AND run_number=?")
      .get(key.name, key.revision, key.run_number)));
  }
  listByRevision(name: string, revision: number) {
    return this.use(db => db.prepare("SELECT * FROM experiment_runs WHERE name=? AND revision=? ORDER BY run_number DESC")
      .all(name, revision).map(row => {
        const { request_id, instance, task_id, mock } = read(row)!;
        return { run_number: Number(row.run_number), request_id, instance, task_id, mock };
      }));
  }
  byTask(task: string) {
    return this.use(db => read(db.prepare("SELECT * FROM experiment_runs WHERE task_id=?").get(task)));
  }
  reserve(key: RunKey, instance: string, plan: Static<typeof SavedPlanSchema>, budget: ReturnType<typeof planningBudget>, mock = true) {
    const request = randomUUID();
    return this.use(db => {
      const { changes } = db.prepare(`INSERT INTO experiment_runs(name,revision,run_number,request_id,instance,snapshot)
        SELECT name,revision,?,?,?,? FROM plans WHERE name=? AND revision=?
        ON CONFLICT(name,revision,run_number) DO NOTHING`).run(key.run_number, request, instance, JSON.stringify({ plan, budget, mock }), key.name, key.revision);
      const record = read(db.prepare("SELECT * FROM experiment_runs WHERE name=? AND revision=? AND run_number=?").get(key.name, key.revision, key.run_number));
      if (!record) throw new DshClientError(DshClientCode.PlanRevisionConflict);
      return { record, created: changes === 1 };
    });
  }
  beginSend(request: string, instance: string) {
    return this.use(db => {
      const result = db.prepare(`INSERT INTO experiment_run_sends(request_id,outstanding)
        SELECT request_id,1 FROM experiment_runs WHERE request_id=? AND instance=? AND task_id IS NULL
        ON CONFLICT(request_id) DO UPDATE SET outstanding=outstanding+1`).run(request, instance);
      if (result.changes === 1) return null;
      const row = db.prepare("SELECT task_id FROM experiment_runs WHERE request_id=? AND instance=?").get(request, instance);
      if (typeof row?.task_id === "string") return row.task_id;
      throw new DshClientError(DshClientCode.PlanRevisionConflict);
    });
  }
  unregistered(request: string, instance: string) {
    this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      db.prepare("UPDATE experiment_run_sends SET outstanding=outstanding-1 WHERE request_id=? AND outstanding>0").run(request);
      db.prepare(`DELETE FROM experiment_runs WHERE request_id=? AND instance=? AND task_id IS NULL
        AND EXISTS (SELECT 1 FROM experiment_run_sends WHERE request_id=? AND outstanding=0)`).run(request, instance, request);
      db.prepare("DELETE FROM experiment_run_sends WHERE request_id=? AND outstanding=0").run(request);
      db.exec("COMMIT");
    });
  }
  bind(request: string, task: string) {
    this.use(db => {
      db.exec("BEGIN IMMEDIATE");
      db.prepare("UPDATE experiment_runs SET task_id=? WHERE request_id=? AND (task_id IS NULL OR task_id=?)").run(task, request, task);
      db.prepare("DELETE FROM experiment_run_sends WHERE request_id=?").run(request);
      db.exec("COMMIT");
    });
  }
}
