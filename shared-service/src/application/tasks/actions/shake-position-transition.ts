import type { ActiveShakeProgress } from "../../../domain/active-action-progress.js";
import { matchesPublishedEntity } from "../../../domain/published-entity.js";
import { ShakeStage } from "../../../../../contracts/src/action-progress.js";
import type { ShakeProgress } from "../../../../../contracts/src/action-progress.js";
import type { DependencyVersions } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../contracts/src/execution-unit.js";
import type { Correlation } from "../../../../../contracts/src/journal.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { nextShakeMotion } from "../../actions/shake-motion.js";
import { initialShakeTask } from "./shake-start.js";
import { deviceBoundarySettlement } from "../core/device-boundary-task-control.js";
import { positionAdvanceDraft } from "../primitives/position-effect-draft.js";
import { createPositionUnit, nextPositionVersion, positionIdentity, positionResources, positionTransition, projectPositionDevice,
  requirePosition as check, reservePositionDevice, updatedPositionTask, WaterPositionErrorCode } from "../primitives/position-transition-support.js";
import type { PositionDispatchBinding, PositionTransition, PositionTransitionInput, PositionUnit, SavedPositionObservation } from "../primitives/position-transition-support.js";

export function shakeDependencyVersions(device: SimulationDeviceEntity): DependencyVersions {
  const version = device.value.resources.RACK.resource_version; check(version !== null);
  return { device_state_version: device.value.device_state_version, resource_versions: { [DeviceResource.Rack]: version },
    platform_version: null, valve_version: null, liquid_path_version: null, sources: [] };
}
class ShakeTransitionContext {
  private constructor(readonly input: PositionTransitionInput, readonly definition: ValidatedTaskDefinition,
    readonly actionProgress: ActiveShakeProgress, readonly origin: number, readonly stage: ShakeStage) { Object.freeze(this); }
  static create(input: PositionTransitionInput): ShakeTransitionContext {
    const definition = ValidatedTaskDefinition.create(input.task); check(definition !== undefined);
    const stored = definition.current(input.task); check(stored !== undefined);
    const task = initialShakeTask(stored, input.parent_node_id, input.now_ms);
    const copy = immutableCopy({ ...input, task }), value = copy.task.value, actionProgress = value.progress;
    const action = definition.plan.move_list[value.action_index];
    check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(action?.action === ActionType.Shake && actionProgress?.action === ActionType.Shake && !actionProgress.completed);
    check(actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index] && actionProgress.pending_unit_id === null);
    check(actionProgress.cycle_count === action.cycles && actionProgress.cycle_index < actionProgress.cycle_count);
    let origin = actionProgress.origin_steps;
    if (actionProgress.stage === ShakeStage.Inspect) {
      check(actionProgress.cycle_index === 0 && origin == null && actionProgress.deadline_at === null);
      const position = copy.device.value.resources.RACK.position;
      check(position.knowledge === StateCertainty.Known, WaterPositionErrorCode.PreconditionFailed); origin = position.value;
      check(sameValue(actionProgress.dependency_versions, { device_state_version: null, resource_versions: {}, platform_version: null,
        valve_version: null, liquid_path_version: null, sources: [] }));
    }
    check(origin !== null && origin !== undefined && isShakeStage(actionProgress.stage));
    return new ShakeTransitionContext(copy, definition, actionProgress, origin, actionProgress.stage);
  }
  motion(stage: ShakeStage.Outward | ShakeStage.Return) {
    const decision = nextShakeMotion(this.definition, { device: this.input.device, origin_steps: this.origin, stage,
      expected_dependencies: this.actionProgress.stage === ShakeStage.Inspect ? null : this.actionProgress.dependency_versions });
    check(decision.kind === ExecutionUnitKind.Device, WaterPositionErrorCode.PreconditionFailed); return decision;
  }
  nextFields(dependency_versions: DependencyVersions) {
    return { ...this.actionProgress, origin_steps: this.origin, dependency_versions, pending_unit_id: null,
      node_index: nextPositionVersion(this.actionProgress.node_index), deadline_at: null };
  }
}
abstract class HalfHandler {
  abstract unit(context: ShakeTransitionContext): PositionUnit<ShakeProgress>;
  abstract settled(progress: ShakeProgress, now_ms: number, dwell_ms: number): ShakeProgress;
  protected create(context: ShakeTransitionContext, decision: ReturnType<ShakeTransitionContext["motion"]>, progress: ShakeProgress) {
    const identity = positionIdentity(context.input.execution_identity);
    check(context.actionProgress.deadline_at === null);
    return createPositionUnit(context.input.task, progress, context.actionProgress.node_id, decision.command, decision.dependency_versions, identity);
  }
}
class OutwardHandler extends HalfHandler {
  override unit(context: ShakeTransitionContext): PositionUnit<ShakeProgress> {
    const decision = context.motion(ShakeStage.Outward);
    return this.create(context, decision, { ...context.nextFields(decision.dependency_versions), stage: ShakeStage.Dwell, completed: false });
  }
  override settled(progress: ShakeProgress, now_ms: number, dwell_ms: number): ShakeProgress {
    return { ...progress, deadline_at: new Date(now_ms + dwell_ms).toISOString() };
  }
}
class ReturnHandler extends HalfHandler {
  override unit(context: ShakeTransitionContext): PositionUnit<ShakeProgress> {
    const decision = context.motion(ShakeStage.Return), cycle_index = nextPositionVersion(context.actionProgress.cycle_index);
    const fields = { ...context.nextFields(decision.dependency_versions), cycle_index };
    return this.create(context, decision, cycle_index === context.actionProgress.cycle_count
      ? { ...fields, stage: ShakeStage.Done, completed: true } : { ...fields, stage: ShakeStage.Outward, completed: false });
  }
  override settled(progress: ShakeProgress): ShakeProgress { return progress; }
}
class UnsupportedHandler extends HalfHandler {
  override unit(): never { check(false); }
  override settled(): never { check(false); }
}
const outward = new OutwardHandler(), unsupported = new UnsupportedHandler();
const halves: Readonly<Record<ShakeStage, HalfHandler>> = Object.freeze({
  [ShakeStage.Inspect]: outward, [ShakeStage.Outward]: outward, [ShakeStage.Dwell]: unsupported,
  [ShakeStage.Return]: new ReturnHandler(), [ShakeStage.Done]: unsupported,
});
function isShakeStage(stage: string): stage is ShakeStage { return Object.hasOwn(halves, stage); }
export class ShakePositionReservation {
  private constructor(private readonly context: ShakeTransitionContext, readonly unit: PositionUnit<ShakeProgress>,
    readonly reservation: PositionTransition) { Object.freeze(this); }
  get resources() { return positionResources(this.unit.command); }
  static create(input: PositionTransitionInput): ShakePositionReservation {
    const context = ShakeTransitionContext.create(input), before = context.input, unit = halves[context.stage].unit(context);
    const pending: ActiveShakeProgress = { ...context.actionProgress, origin_steps: context.origin, pending_unit_id: unit.unit_id, dependency_versions: unit.dependency_versions };
    return new ShakePositionReservation(context, unit, positionTransition(EffectCommitPhase.Reserve, unit, before,
      updatedPositionTask(before.task, pending, unit, input.now_ms), reservePositionDevice(before.device, unit.command), []));
  }
  settle(current: Pick<PositionTransitionInput, "task" | "device" | "now_ms">, binding: PositionDispatchBinding, saved: SavedPositionObservation, commit_id: string): PositionTransition {
    const [task, device] = this.reservation.changes;
    const status = deviceBoundarySettlement(task.replacement, current.task);
    check(status !== null && matchesPublishedEntity(current.device, device.replacement));
    const nextDevice = projectPositionDevice(this.context.input.device, current.device, this.unit, binding, saved, commit_id);
    const next = halves[this.context.stage].settled(this.unit.next_progress, current.now_ms, this.context.definition.snapshot.actions.shake.dwell_ms);
    const progress: ShakeProgress = { ...next, dependency_versions: shakeDependencyVersions(nextDevice) };
    const updated = updatedPositionTask(current.task, progress, null, current.now_ms);
    const replacement = { ...updated, value: { ...updated.value, status,
      finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } };
    return positionTransition(EffectCommitPhase.Settle, this.unit, current, replacement, nextDevice, [saved.fact.event_id]);
  }
}
export function prepareShakeDwellAdvance(input: PositionTransitionInput, commit_id: string, correlation: Correlation) {
  const context = ShakeTransitionContext.create(input), actionProgress = context.actionProgress;
  check(actionProgress.stage === ShakeStage.Dwell && actionProgress.deadline_at !== null && input.now_ms >= Date.parse(actionProgress.deadline_at), WaterPositionErrorCode.PreconditionFailed);
  const decision = context.motion(ShakeStage.Return);
  return positionAdvanceDraft(context.input, { ...context.nextFields(decision.dependency_versions), stage: ShakeStage.Return, completed: false }, commit_id, correlation);
}
