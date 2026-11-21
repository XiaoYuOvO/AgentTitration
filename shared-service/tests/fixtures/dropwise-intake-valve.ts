import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseIntake } from "../../src/application/tasks/transfer/dropwise-intake-preparation.js";
import { WaterPositionExecutionStatus } from "../../src/application/tasks/primitives/water-position-execution.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseIntakeInput } from "./dropwise-intake.js";
import { dropwiseSourcePositionRuntime } from "./dropwise-source-position-runtime.js";
import { waterValveBinding } from "./water-valve.js";

export function createDropwiseIntakeValveInput(fraction = false) {
  const base = createDropwiseIntakeInput(fraction ? "1" : "0", "2"), task = prepareDropwiseIntake(base, fixtureId(6400)).changes[0].replacement;
  const input = structuredClone({ ...base, task, execution_identity: { unit_id: waterValveBinding.unit_id, operation_id: waterValveBinding.operation_id } }), progress = input.task.value.progress;
  if (progress?.action !== ActionType.Dropwise || progress.completed || !progress.transfer_progress) throw new Error("Dropwise source required.");
  const fixed = ValidatedTaskDefinition.create(input.task)!, target = fixed.resolvePosition({ kind: TransferLocationKind.Source, source_id: fixtureId(41), depth_z: 1 });
  for (const [resource, value] of [[input.device.value.resources.X, target.x_steps], [input.device.value.resources.Y, target.y_steps], [input.device.value.resources.Z, target.z_steps]] as const)
    Reflect.set(resource.position, "value", value);
  Reflect.set(progress.transfer_progress, "stage", TransferStage.Valve); Reflect.set(progress, "dependency_versions", intakeDependencyVersions(input.device, progress.dependency_versions.sources));
  return input;
}
export async function dropwiseIntakeValveRuntime(fraction = false) {
  const env = await dropwiseSourcePositionRuntime(fraction);
  try {
    await env.advance();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Platform query required.");
    await env.motion();
    if ((await env.query.execute(env.queryRequest())).status !== WaterPositionExecutionStatus.Succeeded) throw new Error("Z query required.");
    await env.motion(); return env;
  } catch (error) { await env.port.close(); throw error; }
}
