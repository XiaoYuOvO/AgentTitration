import { WriteStatus } from "../../../contracts/src/journal.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { SimulationJournalReplay } from "../../src/infrastructure/persistence/simulation-journal-replay.js";
import { createAddInspectionStore } from "./add-inspection.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";

export async function createDropwiseIntakeStore(fraction = false) {
  const env = await createAddInspectionStore(createDropwiseInspectionInput(fraction ? "1" : "0", "2"));
  const started = await env.writer.commit(prepareDropwiseInspectionCommit(env.current(), dropwiseInspectionIdentity()));
  if (started.status !== WriteStatus.Durable) throw new Error(`Dropwise inspection failed: ${JSON.stringify(started)}`);
  return env;
}
export function replayDropwiseIntake(env: Awaited<ReturnType<typeof createDropwiseIntakeStore>>) {
  const source = new SimulationJournalReplay(2);
  for (const line of env.files.bytes.toString("utf8").trimEnd().split("\n")) source.consumeLine(Buffer.from(`${line}\n`), env.segment);
  return source;
}
