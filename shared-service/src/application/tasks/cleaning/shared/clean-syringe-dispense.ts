import { residuePassSteps, CleanStage, CleanStrategy } from "../../../../../../contracts/src/action-subprogress.js";
import { StandaloneCleanRoute } from "../../../../../../contracts/src/simulation-snapshot.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { discardSteps } from "../../../../domain/titration-residue.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../../domain/collections.js";
import { matchesPublishedEntity } from "../../../../domain/published-entity.js";
import { requireCleanContents, CleanPositionError, StandaloneCleanError, cleanLiftSourcesMatch, type StandaloneCleanParallelContext, type AddPreCleanContext, type AddPostCleanContext, type DeliveredPostCleanContext, isDeliveredCleanProgress } from "../../../actions/cleaning/index.js";
import type { DeviceTransitionInput } from "../../../actions/core/index.js";
import { intakeDependencyVersions, PumpContextError, PumpContextErrorCode, requirePump as check, valveReady } from "../../../actions/transfer/index.js";
import { cleanPumpCommand, requireCleanWastePosition } from "./clean-parallel-context.js";
import { deviceBoundarySettlement, nextPumpVersion, PumpExecutionPolicy, PumpExecutor, pumpTransition, reservedSyringeDevice,
  settledDispenseDevice, updatedSyringeTask, type PumpExecutionRequest, type WaterPumpExecutorOptions, type SyringePumpUnit,
  type PumpDispatchBinding, type SavedPumpObservation } from "../../primitives/index.js";
import { DropwiseIntakeError } from "../../../actions/dropwise/index.js";
import type { CleanDriverAction } from "./clean-driver-execution.js";

type Context = StandaloneCleanParallelContext | AddPreCleanContext | AddPostCleanContext | DeliveredPostCleanContext;
const strategySettings = { [CleanStrategy.Standalone]: "standalone_clean", [CleanStrategy.Pre]: "pre_clean", [CleanStrategy.Post]: "post_clean" } as const;
const validId = createValidator(Uuid);
class SingleDispensePolicy<A extends CleanDriverAction> extends PumpExecutionPolicy<A> {
  constructor(private readonly strategy: CleanStrategy, private readonly capture: (input: DeviceTransitionInput) => Context) { super(); }
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<A>) {
    const p = task.value.progress;
    if (!p || p.completed || task.value.task_version !== request.expected_task_version || p.action_id !== request.identity.action_id
      || p.action_index !== request.identity.action_index) return false;
    if (p.action !== ActionType.Clean && p.action !== ActionType.Add && p.action !== ActionType.Water && !isDeliveredCleanProgress(p, request.identity)) return false;
    const clean = p.action === ActionType.Clean ? p : p.clean_progress;
    return clean?.strategy === this.strategy && clean.stage === CleanStage.ParallelDispense && clean.node_id === request.identity.node_id;
  }
  override createReservation(input: DeviceTransitionInput) {
    try { return this.reserve(input); }
    catch (error) {
      if (error instanceof CleanPositionError || error instanceof StandaloneCleanError || error instanceof DropwiseIntakeError)
        throw new PumpContextError(PumpContextErrorCode.InvalidState, { cause: error });
      throw error;
    }
  }
  private reserve(input: DeviceTransitionInput) {
    const context = this.capture(input);
    const { definition, task, device, progress } = context, { snapshot } = definition;
    const config = snapshot.actions[strategySettings[this.strategy]], path = device.value.liquid_path, identity = input.execution_identity;
    const route = this.strategy === CleanStrategy.Standalone ? snapshot.actions.standalone_clean_route : snapshot.actions.attached_clean_route;
    check(context.clean.strategy === this.strategy && context.clean.stage === CleanStage.ParallelDispense && context.clean.deadline_at === null);
    const steps = residuePassSteps(context.clean);
    if (steps !== undefined) check(progress.action === ActionType.Titrate && this.strategy === CleanStrategy.Post && discardSteps(task, device.value) === steps);
    check((route === StandaloneCleanRoute.SyringeOnly || steps !== undefined) && identity !== undefined && validId(identity.operation_id).valid && validId(identity.unit_id).valid);
    check(path.knowledge === StateCertainty.Known && valveReady(device) && config.syringe_dispense.delta_steps === -config.aspirate.delta_steps);
    check(steps !== undefined || cleanLiftSourcesMatch(context, true));
    const source = snapshot.sources.find(s => s.source_id === (steps ? path.syringe_contents.value.source_id : snapshot.bindings.syringe_clean));
    check(source !== undefined);
    requireCleanContents(context, source, steps ?? config.aspirate.delta_steps);
    requireCleanWastePosition(context, config.dispense_us);
    const deps = progress.dependency_versions, calibration = snapshot.calibrations.SYRINGE;
    check(sameValue(deps, intakeDependencyVersions(device, deps.sources)));
    const command = cleanPumpCommand(context, DeviceResource.Syringe, { ...config.syringe_dispense, delta_steps: -(steps ?? config.aspirate.delta_steps) });
    const advanced = { node_index: nextPumpVersion(progress.node_index), pending_unit_id: null };
    const success = progress.action === ActionType.Clean ? { ...progress, ...advanced, stage: CleanStage.PostLift } :
      { ...progress, ...advanced, clean_progress: { ...context.clean, stage: CleanStage.PostLift, pending_unit_id: null } };
    const unit: SyringePumpUnit<typeof progress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device,
      unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: context.clean.node_id, plan_revision: task.value.plan_revision,
      command, next_progress: success, dependency_versions: deps, member_effects: [{ member_index: 0, origin: MemberOrigin.Task,
        kind: MemberEffectKind.Dispense, source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id,
        calibration_version: calibration.version, requested_steps: command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Waste, waste_id: context.clean.waste_id }, liquid_path_effect: LiquidPathEffect.Update }] });
    const pending = progress.action === ActionType.Clean ? { ...progress, pending_unit_id: unit.unit_id } :
      { ...progress, pending_unit_id: unit.unit_id, clean_progress: { ...context.clean, pending_unit_id: unit.unit_id } };
    const reservation = pumpTransition(EffectCommitPhase.Reserve, unit, context, updatedSyringeTask(task, pending, unit, input.now_ms), reservedSyringeDevice(device, path), []);
    return { resources: [DeviceResource.Syringe] as const, unit, reservation,
      settle(current: DeviceTransitionInput, binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string) {
        const status = deviceBoundarySettlement(reservation.changes[0].replacement, current.task);
        check(status !== null && matchesPublishedEntity(current.device, reservation.changes[1].replacement) && validId(commit_id).valid);
        const finished = settledDispenseDevice({ device, path, remaining: { numerator: "0", denominator: "1" } }, current.device, unit, binding, saved, commit_id);
        const next = { ...success, dependency_versions: intakeDependencyVersions(finished, deps.sources) };
        const updated = updatedSyringeTask(current.task, next, null, current.now_ms);
        return pumpTransition(EffectCommitPhase.Settle, unit, current, { ...updated, value: { ...updated.value, status, finished_at: status === TaskStatus.Cancelled ? updated.value.updated_at : null } }, finished, [saved.fact.event_id]);
      } };
  }
}
export class CleanSyringeDispenseExecutor<A extends CleanDriverAction> extends PumpExecutor<A> {
  constructor(options: WaterPumpExecutorOptions, strategy: CleanStrategy, capture: (input: DeviceTransitionInput) => Context) {
    super(options, new SingleDispensePolicy<A>(strategy, capture));
  }
}
