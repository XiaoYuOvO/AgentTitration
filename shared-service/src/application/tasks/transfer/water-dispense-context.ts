import { WaterStage } from "../../../../../contracts/src/action-progress.js";
import type { WaterProgress } from "../../../../../contracts/src/action-progress.js";
import { TransferDirection, TransferLocationKind, TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import type { TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { immutableCopy } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { nextTransferPosition } from "../../actions/transfer-position.js";
import { WaterDispenseError, WaterDispenseExecutionCode as Code } from "./water-dispense-execution.js";
import { WaterPositionQueryContext } from "./water-position-query.js";
import { WaterPositionError } from "./water-position-transition.js";
import type { WaterDispenseExecutionRequest, WaterDispenseExecutorOptions } from "./water-dispense-execution.js";

type Parent = Extract<WaterProgress, { completed: false }>;
type TargetTransfer = TransferProgress & Readonly<{ location: Extract<TransferProgress["location"], { kind: TransferLocationKind.Target }> }>;
function check(condition: boolean): asserts condition { if (!condition) throw new WaterDispenseError(Code.InvalidState); }
export class WaterDispenseContext {
  private constructor(readonly definition: ValidatedTaskDefinition, readonly task: SimulationTaskEntity,
    readonly device: SimulationDeviceEntity, readonly parent: Parent, readonly transfer: TargetTransfer, readonly now_ms: number) { Object.freeze(this); }
  static initial(options: WaterDispenseExecutorOptions, request: WaterDispenseExecutionRequest): WaterDispenseContext {
    const captured = ValidatedTaskDefinition.capture(options.store.readTask(request.task_id)); check(captured !== undefined);
    const context = WaterDispenseContext.read(options, request, captured.definition, captured.task);
    check(context.task.value.task_version === request.expected_task_version && context.parent.stage === WaterStage.Target && context.transfer.stage === TransferStage.Lift);
    return context;
  }
  static read(options: WaterDispenseExecutorOptions, request: WaterDispenseExecutionRequest, definition: ValidatedTaskDefinition, source = options.store.readTask(request.task_id)): WaterDispenseContext {
    const task = definition.current(source), device = options.store.readDevice(options.device_id);
    check(task !== undefined); check(device !== null);
    const value = task.value, parent = value.progress, action = definition.plan.move_list[value.action_index];
    check(value.status === TaskStatus.Running && value.pause === null && !value.cancel_intent && value.inflight_unit === null);
    check(action?.action === ActionType.Water && parent?.action === ActionType.Water && !parent.completed);
    check(parent.action_id === request.identity.action_id && parent.action_id === value.action_ids[value.action_index]
      && parent.action_index === request.identity.action_index && parent.action_index === value.action_index && parent.pending_unit_id === null);
    check(parent.stage === WaterStage.Target || parent.stage === WaterStage.Dispense);
    const transfer = parent.transfer_progress;
    check(transfer !== null && transfer.node_id === request.identity.node_id && transfer.pending_unit_id === null
      && transfer.direction === TransferDirection.Dispense && transfer.location.kind === TransferLocationKind.Target
      && transfer.location.tube_id === action.target_tube && BigInt(transfer.selected_steps) > 0n);
    return new WaterDispenseContext(definition, task, immutableCopy(device), parent, { ...transfer, location: transfer.location }, options.now());
  }
  positionDecision() {
    return nextTransferPosition(this.definition, { device: this.device, progress: this.transfer, request: this.transfer.location,
      expected_dependencies: this.parent.dependency_versions.device_state_version === null ? null : this.parent.dependency_versions });
  }
  canQueryPosition(): boolean {
    try { WaterPositionQueryContext.create(this); return true; }
    catch (error) { if (error instanceof WaterPositionError) return false; throw error; }
  }
  completedTask(): SimulationTaskEntity {
    const z = this.device.value.resources.Z;
    check(this.parent.stage === WaterStage.Dispense && this.transfer.stage === TransferStage.Done && this.transfer.confirmed_steps === this.transfer.selected_steps
      && z.position.knowledge === StateCertainty.Known && z.position.value === 0 && z.stopped.knowledge === StateCertainty.Known && z.stopped.value);
    return this.task;
  }
}
