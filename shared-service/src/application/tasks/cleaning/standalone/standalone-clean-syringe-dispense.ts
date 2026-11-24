import { CleanStage } from "../../../../../../contracts/src/action-subprogress.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { Uuid } from "../../../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../../../contracts/src/device.js";
import { ExecutionUnitKind } from "../../../../../../contracts/src/execution-unit.js";
import { EffectDestinationKind, LiquidPathEffect, MemberEffectKind, MemberOrigin } from "../../../../../../contracts/src/journal-schema.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import { EffectCommitPhase } from "../../../../../../contracts/src/simulation-commit.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../../contracts/src/validation.js";
import { immutableCopy, sameValue } from "../../../../domain/collections.js";
import { matchesPublishedEntity } from "../../../../domain/published-entity.js";
import { requireCleanContents, cleanLiftSourcesMatch, StandaloneCleanParallelContext } from "../../../actions/cleaning/index.js";
import type { DeviceTransitionInput } from "../../../actions/core/index.js";
import { intakeDependencyVersions, requirePump as check, valveReady } from "../../../actions/transfer/index.js";
import { cleanPumpCommand, requireCleanWastePosition } from "../shared/index.js";
import { deviceBoundarySettlement, nextPumpVersion, PumpExecutionPolicy, PumpExecutor, pumpTransition, reservedSyringeDevice,
  settledDispenseDevice, updatedSyringeTask, type PumpExecutionRequest, type WaterPumpExecutorOptions, type SyringePumpUnit,
  type PumpDispatchBinding, type SavedPumpObservation } from "../../primitives/index.js";

const validId = createValidator(Uuid);
class SingleDispensePolicy extends PumpExecutionPolicy<ActionType.Clean> {
  override matches(task: SimulationTaskEntity, request: PumpExecutionRequest<ActionType.Clean>) {
    const p = task.value.progress;
    return p?.action === ActionType.Clean && !p.completed && p.stage === CleanStage.ParallelDispense
      && task.value.task_version === request.expected_task_version && p.action_id === request.identity.action_id
      && p.action_index === request.identity.action_index && p.node_id === request.identity.node_id;
  }
  override createReservation(input: DeviceTransitionInput) {
    const context = StandaloneCleanParallelContext.create(input);
    const { definition, task, device, progress } = context, { snapshot } = definition;
    const config = snapshot.actions.standalone_clean, path = device.value.liquid_path, identity = input.execution_identity;
    check(context.syringeOnly && identity !== undefined && validId(identity.operation_id).valid && validId(identity.unit_id).valid);
    check(path.knowledge === StateCertainty.Known && valveReady(device) && config.syringe_dispense.delta_steps === -config.aspirate.delta_steps);
    check(cleanLiftSourcesMatch(context, true));
    const source = snapshot.sources.find(s => s.source_id === snapshot.bindings.syringe_clean);
    check(source !== undefined);
    requireCleanContents(context, source, config.aspirate.delta_steps);
    requireCleanWastePosition(context, config.dispense_us);
    const deps = progress.dependency_versions, calibration = snapshot.calibrations.SYRINGE;
    check(sameValue(deps, intakeDependencyVersions(device, deps.sources)));
    const command = cleanPumpCommand(context, DeviceResource.Syringe, config.syringe_dispense);
    const success = { ...progress, stage: CleanStage.PostLift, node_index: nextPumpVersion(progress.node_index), pending_unit_id: null };
    const unit: SyringePumpUnit<typeof progress> = immutableCopy({ schema_version: 1, kind: ExecutionUnitKind.Device,
      unit_id: identity.unit_id, operation_id: identity.operation_id, node_id: progress.node_id, plan_revision: task.value.plan_revision,
      command, next_progress: success, dependency_versions: deps, member_effects: [{ member_index: 0, origin: MemberOrigin.Task,
        kind: MemberEffectKind.Dispense, source_id: source.source_id, batch_id: source.batch_id, calibration_id: calibration.calibration_id,
        calibration_version: calibration.version, requested_steps: command.params.delta_steps.toString(),
        destination: { kind: EffectDestinationKind.Waste, waste_id: progress.waste_id }, liquid_path_effect: LiquidPathEffect.Update }] });
    const pending = { ...progress, pending_unit_id: unit.unit_id };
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
export class StandaloneCleanSyringeExecutor extends PumpExecutor<ActionType.Clean> {
  constructor(options: WaterPumpExecutorOptions) { super(options, new SingleDispensePolicy()); }
}
