import { ActionDecisionKind } from "../../../../../contracts/src/action-decision.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { DurableReceipt } from "../../../../../contracts/src/journal.js";
import { TransferPositionDecisionKind } from "../../actions/transfer-position.js";
import { WaterExecutionError } from "./water-execution.js";
import type { WaterContext } from "./water-context.js";
import type { WaterPositionExecutor } from "../primitives/position-executors.js";
import type { WaterPositionExecutionRequest } from "../primitives/water-position-execution.js";
import { waterPositionDecision } from "./water-position-state.js";

type Decision = ReturnType<typeof waterPositionDecision>["decision"];
type Services = Readonly<{ context: WaterContext; position: WaterPositionExecutor; request: WaterPositionExecutionRequest }>;
abstract class LiftHandler {
  abstract run(services: Services, decision: Decision): Promise<Readonly<{ task_delta: 1; device_delta: 0 }>
    | Readonly<{ task_delta: 2; device_delta: 2; settlement_receipt: DurableReceipt }>>;
}
class MotionHandler extends LiftHandler {
  override async run({ position, request }: Services) {
    const result = await position.execute(request); if ("code" in result) throw new WaterExecutionError(result.code);
    return { task_delta: 2, device_delta: 2, settlement_receipt: result.receipt } as const;
  }
}
class AdvanceHandler extends LiftHandler {
  override async run({ position, request }: Services) {
    const result = await position.advance({ ...request, operation_id: request.execution_identity.operation_id, commit_id: request.reserve_commit_id });
    if ("code" in result) throw new WaterExecutionError(result.code); return { task_delta: 1, device_delta: 0 } as const;
  }
}
class PauseHandler extends LiftHandler {
  override async run(_services: Services, decision: Decision): Promise<never> {
    if (decision.kind !== ActionDecisionKind.Pause) throw new Error("Pause decision required."); throw new WaterExecutionError(decision.reason);
  }
}
const handlers: Readonly<Record<Decision["kind"], LiftHandler>> = Object.freeze({
  [ExecutionUnitKind.Device]: new MotionHandler(), [TransferPositionDecisionKind.Advance]: new AdvanceHandler(), [ActionDecisionKind.Pause]: new PauseHandler(),
});
export function runWaterIntakeLift(services: Services) {
  const decision = waterPositionDecision(services.context, services.context.definition).decision;
  return handlers[decision.kind].run(services, decision);
}
