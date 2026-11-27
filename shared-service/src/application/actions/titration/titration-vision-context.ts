import type { ActiveTitrationProgress } from "../../../domain/active-action-progress.js";
import { pausedForTitrationReadiness } from "./titration-readiness.js";
import { TitrationStage } from "../../../../../contracts/src/action-progress.js";
import { TransferStage } from "../../../../../contracts/src/action-subprogress.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { ActionType } from "../../../../../contracts/src/plan.js";
import { TaskStatus } from "../../../../../contracts/src/task-state.js";
import { TitrationResumeStateError, titrationResumeState } from "./titration-resume-state.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import type { VisionModelSnapshot, VisionProjectSnapshot } from "../../../../../contracts/src/vision-project.js";
import { VisionBindingSchema } from "../../../../../contracts/src/vision-session.js";
import type { VisionBinding } from "../../../../../contracts/src/vision-session.js";
import type { VisionCameraStream } from "../../../../../contracts/src/usb-camera.js";
import { immutableCopy, sameValue } from "../../../domain/collections.js";
import { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { VisionProjectDelivery } from "../../../ports/vision.js";
import { type TitrationTargetInput, TitrationTargetContext } from "./titration-target-context.js";
import { TransferPositionError, PumpContextError, atDispenseTarget, requireSyringeDispenseReady, valveReady } from "../transfer/index.js";
import { TransferLocationError } from "../../../domain/transfer-location.js";

export enum TitrationVisionErrorCode {
  InvalidInput = "invalid_input", InvalidState = "invalid_state", Busy = "busy", ConnectionOccupied = "connection_occupied",
  Unavailable = "unavailable", Timeout = "timeout", InvalidReady = "invalid_ready", StaleContext = "stale_context", Cancelled = "cancelled",
}
export class TitrationVisionError extends Error {
  constructor(readonly code: TitrationVisionErrorCode) { super(code); this.name = "TitrationVisionError"; }
}
export function requireVision(condition: boolean, code = TitrationVisionErrorCode.InvalidState): asserts condition { if (!condition) throw new TitrationVisionError(code); }
export type TitrationVisionInput = TitrationTargetInput;
const validDevice = createValidator(SimulationDeviceEntitySchema);
const validBinding = createValidator(VisionBindingSchema);
function mechanicalContext(input: TitrationVisionInput) {
  try {
    if (input.task.value.status === TaskStatus.Paused) return titrationResumeState(input);
    const context = TitrationTargetContext.forInitialWindow(input), { definition, device } = context;
    requireVision(context.preconditionFailure() === null && valveReady(device));
    requireSyringeDispenseReady(definition, device);
    requireVision(atDispenseTarget(device, definition.resolvePosition(context.request)));
    return context;
  } catch (error) {
    if (error instanceof TitrationResumeStateError || error instanceof TransferPositionError || error instanceof PumpContextError || error instanceof TransferLocationError)
      throw new TitrationVisionError(TitrationVisionErrorCode.InvalidState);
    throw error;
  }
}
export class TitrationVisionContext {
  private constructor(readonly task: TitrationVisionInput["task"], readonly device: TitrationVisionInput["device"], readonly progress: ActiveTitrationProgress,
    readonly project: VisionProjectSnapshot, readonly models: readonly VisionModelSnapshot[]) { Object.freeze(this); }
  static forDelivery(input: TitrationVisionInput): TitrationVisionContext {
    const actionProgress = input.task.value.progress;
    if (actionProgress?.action !== ActionType.Titrate || actionProgress.stage === TitrationStage.Vision) return this.create(input);
    const captured = ValidatedTaskDefinition.capture(input.task), value = input.task.value;
    requireVision(captured !== undefined && validDevice(input.device).valid && input.device.entity_id === input.device.value.device_id);
    requireVision(((value.status === TaskStatus.Running && value.pause === null) || pausedForTitrationReadiness(input.task)) && !value.cancel_intent && value.inflight_unit === null
      && !actionProgress.completed && (actionProgress.stage === TitrationStage.Source || actionProgress.stage === TitrationStage.Target)
      && actionProgress.transfer_progress === null && actionProgress.action_index === value.action_index && actionProgress.action_id === value.action_ids[value.action_index]
      && actionProgress.plan_revision === value.plan_revision && actionProgress.dose_epoch === null && actionProgress.pending_unit_id === null);
    const { definition, task } = captured, action = definition.plan.move_list[actionProgress.action_index];
    requireVision(action?.action === ActionType.Titrate);
    const project = definition.project(action.vision_project_id, action.vision_project_version);
    requireVision(project !== undefined);
    return new TitrationVisionContext(task, immutableCopy(input.device), immutableCopy(actionProgress), project, definition.models(project));
  }
  static create(input: TitrationVisionInput): TitrationVisionContext {
    const actionProgress = input.task.value.progress;
    requireVision(actionProgress?.action === ActionType.Titrate && !actionProgress.completed && actionProgress.stage === TitrationStage.Vision && actionProgress.transfer_progress?.stage === TransferStage.Done);
    const mechanical = mechanicalContext(input);
    const action = mechanical.definition.plan.move_list[actionProgress.action_index];
    requireVision(action?.action === ActionType.Titrate);
    const project = mechanical.definition.project(action.vision_project_id, action.vision_project_version);
    requireVision(project !== undefined);
    const task = mechanical.definition.current(input.task);
    requireVision(task !== undefined);
    return new TitrationVisionContext(task, mechanical.device, immutableCopy(actionProgress), project, mechanical.definition.models(project));
  }
  binding(service_instance_id: string, binding_id: string, connection_id: string): VisionBinding {
    const action = this.task.value.plan.move_list[this.progress.action_index]; requireVision(action?.action === ActionType.Titrate);
    const checked = validBinding({ service_instance_id, binding_id, connection_id, task_id: this.task.entity_id, task_version: this.task.value.task_version,
      device_id: this.device.entity_id, device_version: this.device.version, progress_seq: this.task.value.progress_seq,
      action_id: this.progress.action_id, action_index: this.progress.action_index, plan_revision: this.progress.plan_revision,
      vision_session_id: this.progress.vision_session_id, target_tube: action.target_tube,
      vision_project_id: this.project.vision_project_id, vision_project_version: this.project.vision_project_version, project_hash: this.project.content_hash });
    requireVision(checked.valid, TitrationVisionErrorCode.InvalidInput); return immutableCopy(checked.value);
  }
  delivery(binding: VisionBinding, camera_stream: VisionCameraStream | null = null, camera_device_key?: string): VisionProjectDelivery {
    requireVision(sameValue(binding, this.binding(binding.service_instance_id, binding.binding_id, binding.connection_id)), TitrationVisionErrorCode.InvalidInput);
    const contents = this.device.value.liquid_path.syringe_contents; requireVision(contents.knowledge === StateCertainty.Known);
    const stage = this.progress.stage;
    requireVision(stage === TitrationStage.Source || stage === TitrationStage.Target || stage === TitrationStage.Vision);
    return immutableCopy({ binding, project: this.project, models: this.models, layout: this.task.value.snapshot.layout,
      mechanical_stage: stage, dose_epoch: null, budget_nl: this.progress.budget_nl, used_steps: this.progress.used_steps,
      reserved_steps: this.progress.reserved_steps, syringe_capacity_nl: this.task.value.snapshot.actions.syringe_capacity_nl,
      syringe_contents: contents, ...(camera_device_key && { camera_device_key }), ...(camera_stream !== null ? { camera_stream } : {}) });
  }
}
