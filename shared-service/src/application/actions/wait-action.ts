import { ActionType } from "../../../../contracts/src/plan.js";
import type { DoneDecision, WaitDecision } from "../../../../contracts/src/action-decision.js";
import { WaitStage, type WaitProgress } from "../../../../contracts/src/action-progress.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import { decideWait } from "../../domain/wait-decision.js";
import { ActionCommand } from "./action-command.js";
import type { ActionContext, ActionIdentity } from "./action-command.js";

export class WaitAction extends ActionCommand<ActionType.Wait> {
  readonly action = ActionType.Wait;

  initialProgress(_action: Readonly<ActionOf<ActionType.Wait>>, identity: ActionIdentity<ActionType.Wait>, _context: ActionContext): WaitProgress {
    return {
      schema_version: 1, action: this.action, action_id: identity.action_id, action_index: identity.action_index,
      node_id: identity.node_id, node_index: 0, stage: WaitStage.Waiting, completed: false,
      deadline_at: null, pending_unit_id: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [] },
    };
  }

  next(action: Readonly<ActionOf<ActionType.Wait>>, progress: WaitProgress, context: ActionContext): WaitDecision | DoneDecision {
    return decideWait(action, progress, context.now_ms);
  }
}
