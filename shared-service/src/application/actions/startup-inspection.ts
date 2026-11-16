import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { StartupProgressSchema, StartupStage } from "../../../../contracts/src/action-progress.js";
import type { StartupProgress } from "../../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../../contracts/src/device.js";
import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { PhysicalKnowledge } from "../../../../contracts/src/physical-state.js";
import { PauseReason } from "../../../../contracts/src/task-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { immutableCopy } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { requireStartupInspection as check, StartupInspectionContext } from "./startup-inspection-context.js";
import type { StartupInspectionInput } from "./startup-inspection-context.js";

export enum StartupInspectionDecisionKind { Ready = "ready" }
export type StartupInspectionDecision = Readonly<{ kind: StartupInspectionDecisionKind.Ready; next_progress: Extract<StartupProgress, { completed: true }> }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.DeviceUnknown; locked: true; next_progress: StartupInspectionContext["progress"] }>
  | Readonly<{ kind: ActionDecisionKind.Pause; reason: PauseReason.DeviceNotReady; locked: false; next_progress: StartupInspectionContext["progress"] }>;
const validProgress = createValidator(StartupProgressSchema);
function resourceReady(context: StartupInspectionContext, resource: ReferenceResource): boolean {
  const state = context.device.value.resources[resource], profile = context.definition.snapshot.resource_profiles[resource], capability = context.device.value.capabilities[resource];
  return profile.capabilities.motion && profile.capabilities.counter && capability.knowledge === PhysicalKnowledge.Known && capability.value === true
    && state.resource_version !== null && state.reference.knowledge === PhysicalKnowledge.Known
    && (state.reference.value === ReferenceKind.Home || state.reference.value === ReferenceKind.Manual)
    && state.position.knowledge === PhysicalKnowledge.Known && state.board_position.knowledge === PhysicalKnowledge.Known
    && state.counter_source !== CounterSource.Unknown && state.position.value >= profile.min_position && state.position.value <= profile.max_position;
}
class StartupReadyContext {
  private constructor(private readonly context: StartupInspectionContext) {}
  static create(context: StartupInspectionContext): StartupReadyContext | null {
    const device = context.device.value, resources = context.required_resources;
    const capable = (resource: DeviceResource.Platform | DeviceResource.Valve | DeviceResource.ParSyringeWater) => {
      const value = device.capabilities[resource]; return value.knowledge === PhysicalKnowledge.Known && value.value === true;
    };
    if (device.comm_state !== CommunicationState.Synced || device.communication_generation === null || device.protocol_state_version === null
      || device.mode !== MotionMode.Idle || device.armed.knowledge !== PhysicalKnowledge.Known || device.armed.value !== true) return null;
    if (!resources.every(resource => resourceReady(context, resource))) return null;
    const platform = resources.some(resource => resource === DeviceResource.X || resource === DeviceResource.Y || resource === DeviceResource.Z);
    if (platform && (!capable(DeviceResource.Platform) || device.platform_version === null)) return null;
    if (resources.includes(DeviceResource.Syringe) && !capable(DeviceResource.Valve)) return null;
    if (resources.includes(DeviceResource.Water) && !capable(DeviceResource.ParSyringeWater)) return null;
    return new StartupReadyContext(context);
  }
  complete(): Extract<StartupProgress, { completed: true }> {
    const { device, definition, progress, required_resources } = this.context;
    const platform = required_resources.some(resource => resource === DeviceResource.X || resource === DeviceResource.Y || resource === DeviceResource.Z);
    const checked = validProgress({ ...progress, stage: StartupStage.Done, completed: true, node_index: progress.node_index + 1,
      resource_index: required_resources.length, board_index: new Set(required_resources.map(resource => definition.snapshot.resource_profiles[resource].board)).size,
      dependency_versions: { device_state_version: device.value.device_state_version,
        resource_versions: Object.fromEntries(required_resources.map(resource => [resource, device.value.resources[resource].resource_version])),
        platform_version: platform ? device.value.platform_version : null, valve_version: null, liquid_path_version: null, sources: [] } });
    check(checked.valid && checked.value.completed); return immutableCopy(checked.value);
  }
}
function pause(context: StartupInspectionContext, locked: boolean): StartupInspectionDecision {
  const state = locked ? { reason: PauseReason.DeviceUnknown, locked: true } as const : { reason: PauseReason.DeviceNotReady, locked: false } as const;
  return immutableCopy({ kind: ActionDecisionKind.Pause, next_progress: context.progress, ...state });
}
export function inspectStartup(input: StartupInspectionInput, fixed?: ValidatedTaskDefinition): StartupInspectionDecision {
  const context = StartupInspectionContext.create(input, fixed);
  if (context.device.value.unresolved_effects.length > 0) return pause(context, true);
  const ready = StartupReadyContext.create(context);
  return ready === null ? pause(context, false) : immutableCopy({ kind: StartupInspectionDecisionKind.Ready, next_progress: ready.complete() });
}
