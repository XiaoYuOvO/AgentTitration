import { TransferLocationKind, TransferStage } from "../../../contracts/src/action-subprogress.js";
import { ActionType } from "../../../contracts/src/plan.js";
import { intakeDependencyVersions } from "../../src/application/actions/water-transfer-dependencies.js";
import { prepareDropwiseTarget } from "../../src/application/tasks/transfer/dropwise-target-preparation.js";
import { ValidatedTaskDefinition } from "../../src/domain/validated-task.js";
import { fixtureId } from "./action-context.js";
import { createDropwiseDirectTargetInput, createDropwiseTargetInput } from "./dropwise-target.js";
import { waterPositionBinding } from "./water-position.js";

export function createDropwiseTargetPositionInput(stage = TransferStage.Lift, completed_intake = false) {
  const base = completed_intake ? createDropwiseTargetInput(true) : createDropwiseDirectTargetInput();
  const task = prepareDropwiseTarget(base, fixtureId(7000)).changes[0].replacement, input = structuredClone({ ...base, task,
    execution_identity: { unit_id: waterPositionBinding.unit_id, operation_id: waterPositionBinding.operation_id } }), parent = input.task.value.progress;
  if (parent?.action !== ActionType.Dropwise || parent.completed || !parent.transfer_progress) throw new Error("Dropwise target required.");
  const definition = ValidatedTaskDefinition.create(input.task)!, target = definition.resolvePosition({ kind: TransferLocationKind.Target, tube_id: 0 });
  Reflect.set(parent.transfer_progress, "stage", stage);
  Reflect.set(input.device.value.resources.Z.position, "value", stage === TransferStage.Lift ? 11 : 0);
  Reflect.set(input.device.value.resources.X.position, "value", stage === TransferStage.Move ? target.x_steps + 10 : target.x_steps);
  Reflect.set(input.device.value.resources.Y.position, "value", target.y_steps);
  Reflect.set(parent, "dependency_versions", intakeDependencyVersions(input.device, parent.dependency_versions.sources));
  return input;
}
