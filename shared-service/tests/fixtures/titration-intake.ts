import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ActionContext } from "../../src/application/actions/action-command.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createTitrationInspectionInput } from "./titration-inspection.js";
import { createTitrationInspectionStore, titrationInspectionCommitIdentity } from "./titration-inspection-commit.js";

export function createTitrationIntakeAcceptedInput(numerator = "0", denominator = "1"): ActionContext {
  return structuredClone(createTitrationInspectionInput(numerator, denominator));
}
export async function createTitrationIntakeStore(input = createTitrationIntakeAcceptedInput()) {
  const env = await createTitrationInspectionStore(input), inspection = prepareTitrationInspectionCommit(env.current(), titrationInspectionCommitIdentity());
  const result = await env.writer.commit(inspection);
  if (result.status !== WriteStatus.Durable) throw new Error(`Titration inspection failed: ${JSON.stringify(result)}`);
  const progress = env.current().task.value.progress;
  if (progress?.action !== ActionType.Titrate || progress.completed || progress.stage !== TitrationStage.Source || progress.node_index !== 1) {
    throw new Error("First titration Source required.");
  }
  return { ...env, inspection };
}
export async function createTitrationIntakeInput(numerator = "0", denominator = "1"): Promise<ActionContext> {
  return (await createTitrationIntakeStore(createTitrationIntakeAcceptedInput(numerator, denominator))).current();
}
export function replayTitrationIntake(env: Awaited<ReturnType<typeof createTitrationIntakeStore>>) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
