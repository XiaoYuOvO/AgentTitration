import { WriteStatus } from "../../../contracts/src/journal.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { DropwiseIntakeLiftExecutor } from "../../src/application/tasks/primitives/position-executors.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { createAddInspectionStore } from "./add-inspection.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";
import { dropwiseIntakeLiftRuntime } from "./dropwise-intake-lift.js";

export async function createDropwiseTargetStore(completed_intake = false) {
  if (completed_intake) {
    const env = await dropwiseIntakeLiftRuntime(true);
    try {
      const result = await new DropwiseIntakeLiftExecutor(env.options).execute(env.request());
      if (result.status !== WaterPositionExecutionStatus.Succeeded) throw new Error(`Dropwise lift failed: ${result.code}`);
      return { files: env.files, codec: env.codec, segment: env.segment, instance: env.options.service_instance_id, writer: env.writer,
        now: env.options.now, close: () => env.port.close(), current: () => ({ ...env.current(),
          inventories: env.input.inventories.map(value => env.writer.readInventory(value.entity_id)!) }) };
    } catch (error) { await env.port.close(); throw error; }
  }
  const input = structuredClone(createDropwiseInspectionInput("1151", "2"));
  Reflect.set(input.device.value.resources.SYRINGE.position, "value", 100);
  const env = await createAddInspectionStore(input);
  const started = await env.writer.commit(prepareDropwiseInspectionCommit(env.current(), dropwiseInspectionIdentity()));
  if (started.status !== WriteStatus.Durable) throw new Error("Durable target inspection required.");
  return { files: env.files, codec: env.codec, segment: env.segment, instance: env.instance, writer: env.writer,
    current: env.current, now: () => input.now_ms, close: async () => {} };
}
