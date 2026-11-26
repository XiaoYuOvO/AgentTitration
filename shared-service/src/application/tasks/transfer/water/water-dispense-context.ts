import type { WaterExecutionRequest } from "./water-execution.js";
import type { ActiveWaterProgress } from "../../../../domain/active-action-progress.js";
import { WaterStage } from "../../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../../domain/validated-task.js";
import { nextTransferPosition } from "../../../actions/transfer/index.js";
import {
  WaterDispenseError, DispenseExecutionCode as Code,
  type DispenseExecutorOptions,
} from "../shared/index.js";
import { WaterPositionQueryContext } from "./water-position-query.js";
import { WaterPositionError } from "../../primitives/index.js";

type TargetTransfer = TransferProgress & Readonly<{ location: Extract<TransferProgress["location"], { kind: TransferLocationKind.Target }> }>;
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
export class WaterDispenseContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly device: SimulationDeviceEntity, readonly actionProgress: ActiveWaterProgress, readonly transfer: TargetTransfer, readonly now_ms: number) { Object.freeze(this); }
  static initial(options: DispenseExecutorOptions, request: WaterExecutionRequest): WaterDispenseContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id)); check(captured !== undefined);
    const context = WaterDispenseContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && context.actionProgress.stage === WaterStage.Target && context.transfer.stage === TransferStage.Lift);
    return context;
  }
  static read(options: DispenseExecutorOptions, request: WaterExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): WaterDispenseContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id);
    check(task !== undefined); check(device !== null);
    const value = task.value, actionProgress = value.progress, action = definition.plan.move_list[value.action_index];
    check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(action?.action === ActionType.Water && actionProgress?.action === ActionType.Water && !actionProgress.completed);
    check(actionProgress.action_id === request.identity.action_id && actionProgress.action_id === value.action_ids[value.action_index]
      && actionProgress.action_index === request.identity.action_index && actionProgress.action_index === value.action_index && actionProgress.pending_unit_id === null);
    check(actionProgress.stage === WaterStage.Target || actionProgress.stage === WaterStage.Dispense);
    const transfer = actionProgress.transfer_progress;
    check(transfer !== null && transfer.node_id === request.identity.node_id && transfer.pending_unit_id === null
      && transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target
      && transfer.location.tube_id === action.target_tube && BigInt(transfer.selected_steps) > 0n);
    return new WaterDispenseContext(definition, task, immutableCopy(device), actionProgress, { ...transfer, location: transfer.location }, options.now());
  }
  positionDecision() {
    return nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.transfer.location,
      expected_dependencies: this.actionProgress.dependency_versions.device_state_version === null ? null : this.actionProgress.dependency_versions });
  }
  canQueryPosition(): boolean {
    try { WaterPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError) return false; throw error; }
  }
  completedTask(): SimulationTaskEntity {
    const z = this.device.value.resources.Z;
    check(this.actionProgress.stage === WaterStage.Dispense && this.transfer.stage === TransferStage.Done && this.transfer.confirmed_steps === this.transfer.selected_steps
      && z.position.knowledge === StateCertainty.Known && z.position.value <= (this.definition.snapshot.z_geometry?.lateral_max_steps ?? 0) && z.stopped.knowledge === StateCertainty.Known && z.stopped.value);
    return this.task;
  }
}
