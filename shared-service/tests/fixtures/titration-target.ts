import { TitrationStage } from "../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../contracts/src/action-subprogress.js";
import { WriteStatus } from "../../../contracts/src/journal.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { prepareTitrationInspectionCommit } from "../../src/application/tasks/titration/titration-inspection-commit.js";
import { TitrationIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createTitrationInspectionInput } from "./titration-inspection.js";
import { createTitrationInspectionStore, titrationInspectionCommitIdentity } from "./titration-inspection-commit.js";
import { titrationIntakeLiftRuntime } from "./titration-intake-lift.js";

export function createTitrationDirectTargetInput(numerator = "1001", denominator = "2") {
  const input = createTitrationInspectionInput(numerator, denominator);
  const inspection = prepareTitrationInspectionCommit(input, titrationInspectionCommitIdentity());
  return structuredClone({ ...input, task: inspection.changes[0].replacement });
}

export async function createTitrationTargetStore(completed_intake = false, fraction = true) {
  if (completed_intake) {
    const env = await titrationIntakeLiftRuntime(fraction);
    try {
      const result = await new TitrationIntakeLiftExecutor(env.options).execute(env.request());
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Titration lift failed: ${result.code}`);
      const parent = env.current().task.value.progress;
      if (parent?.action !== ActionType.Titrate || parent.completed || parent.stage !== TitrationStage.Aspirate || parent.transfer_progress?.stage !== TransferStage.Done) {
        throw new Error("Completed titration intake required.");
      }
      return { files: env.files, codec: env.codec, segment: env.segment, instance: env.options.service_instance_id, writer: env.writer,
        now: env.options.now, close: () => env.port.close(), current: () => ({ ...env.current(),
          inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) }) };
    } catch (error) { await env.port.close(); throw error; }
  }
  const input = createTitrationInspectionInput("1001", "2"), env = await createTitrationInspectionStore(input);
  const result = await env.writer.commit(prepareTitrationInspectionCommit(env.current(), titrationInspectionCommitIdentity()));
  if (result.status !== WriteStatus.Durable) throw new Error("Durable titration target inspection required.");
  const parent = env.current().task.value.progress;
  if (parent?.action !== ActionType.Titrate || parent.completed || parent.stage !== TitrationStage.Target || parent.node_index !== 1
    || parent.transfer_progress !== null || parent.dependency_versions.sources.length !== 0) throw new Error("First titration Target required.");
  return { files: env.files, codec: env.codec, segment: env.segment, instance: env.instance, writer: env.writer,
    current: env.current, now: () => input.now_ms, close: async () => {} };
}

export async function createTitrationTargetInput(fraction = false) {
  const env = await createTitrationTargetStore(true, fraction);
  try { return structuredClone(env.current()); } finally { await env.close(); }
}
