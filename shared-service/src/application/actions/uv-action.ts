import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import type { DoneDecision, NonVisualDecision, PauseDecision } from "../../../../contracts/src/action-decision.js";
import { UvStage } from "../../../../contracts/src/action-progress.js";
import type { UvProgress } from "../../../../contracts/src/action-progress.js";
import { DeviceResource, NativeOperation } from "../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../contracts/src/journal-schema.js";
import { ActionType } from "../../../../contracts/src/plan.js";
import type { ActionOf } from "../../../../contracts/src/plan.js";
import { quantizeVolumeNl, volumeMlToNl } from "../../domain/numeric.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { ActionCommand } from "./action-command.js";
import type { ActionContext, ActionIdentity } from "./action-command.js";
import { UvActionContext, UvCompletionContext, UvInspectContext } from "./uv-context.js";

export { UvActionError, UvActionErrorCode } from "./uv-context.js";
export class UvAction extends ActionCommand<ActionType.Uv> {
  override readonly action = ActionType.Uv;

  override initialProgress(action: Readonly<ActionOf<ActionType.Uv>>, identity: ActionIdentity<ActionType.Uv>, context: ActionContext): UvProgress {
    const total = quantizeVolumeNl(volumeMlToNl(action.volume_ml), context.task.value.snapshot.calibrations.UV);
    return { schema_version: 1, action: this.action, ...identity, node_index: 0, stage: UvStage.Inspect, completed: false,
      total_steps: total.toString(), confirmed_steps: "0", pending_unit_id: null,
      dependency_versions: { device_state_version: null, resource_versions: {}, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [] } };
  }

  override next(action: Readonly<ActionOf<ActionType.Uv>>, progress: UvProgress, context: ActionContext,
    definition?: ValidatedTaskDefinition): NonVisualDecision {
    return this.nextValidated(UvActionContext.create(action, progress, context, definition));
  }

  nextValidated(context: UvActionContext): NonVisualDecision {
    if (context.progress.stage === UvStage.Pump) {
      const completion = UvCompletionContext.create(context);
      return completion instanceof UvCompletionContext ? this.finish(completion) : completion;
    }
    const inspect = UvInspectContext.create(context);
    return inspect instanceof UvInspectContext ? this.nextInspect(inspect) : inspect;
  }

  nextInspect(context: UvInspectContext): NonVisualDecision {
    const { base, motion, sourceBudget } = context, { progress, execution } = base;
    const { source, calibration } = sourceBudget, { profile, delta, resource_version } = motion;
    const dependencies = context.dependencies();
    return { schema_version: 1, kind: ExecutionUnitKind.Device, unit_id: execution.unit_id, operation_id: execution.operation_id,
      node_id: progress.node_id, plan_revision: base.input.task.value.plan_revision, dependency_versions: dependencies,
      command: { operation: NativeOperation.PumpMove, params: { pump: DeviceResource.Uv, delta_steps: Number(delta), speed_raw: profile.speed_raw,
        pump_version: resource_version, valve_version: 0, timeout_ms: profile.operation_timeout_ms } },
      member_effects: [{ member_index: 0, origin: MemberOrigin.Task, kind: MemberEffectKind.Transfer, source_id: source.source_id, batch_id: source.batch_id,
        calibration_id: calibration.calibration_id, calibration_version: calibration.version, requested_steps: delta.toString(),
        destination: { kind: EffectDestinationKind.Fixed, source_id: source.source_id }, liquid_path_effect: LiquidPathEffect.Preserve }],
      next_progress: { ...progress, stage: UvStage.Pump, node_index: progress.node_index + 1,
        confirmed_steps: base.total.toString(), dependency_versions: dependencies },
    };
  }

  private finish(context: UvCompletionContext): DoneDecision | PauseDecision {
    const { base, fact } = context, progress = base.progress;
    const next_progress: Extract<UvProgress, { completed: true }> = { ...progress, stage: UvStage.Done, completed: true, node_index: progress.node_index + 1 };
    return { schema_version: 1, kind: ActionDecisionKind.Done, next_progress, result: {
      schema_version: 1, completed_at: new Date(base.input.now_ms).toISOString(), progress: next_progress, evidence_ids: [fact.event_id],
    } };
  }
}
