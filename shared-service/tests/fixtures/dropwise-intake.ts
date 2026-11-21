import type { ActionContext } from "../../src/application/actions/action-command.js";
import { prepareDropwiseInspectionCommit } from "../../src/application/tasks/transfer/dropwise-inspection-commit.js";
import { createDropwiseInspectionInput, dropwiseInspectionIdentity } from "./dropwise-inspection.js";

export function createDropwiseIntakeInput(numerator = "0", denominator = "1"): ActionContext {
  const input = createDropwiseInspectionInput(numerator, denominator), inspected = prepareDropwiseInspectionCommit(input, dropwiseInspectionIdentity());
  return { ...input, task: inspected.changes[0].replacement };
}
