import { ActionDecisionKind } from "../../../../contracts/src/action-decision.js";
import { StartupProgressSchema, StartupStage } from "../../../../contracts/src/action-progress.js";
import type { StartupProgress } from "../../../../contracts/src/action-progress.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../../contracts/src/device.js";
import { CommunicationState, CounterSource, MotionMode, ReferenceKind } from "../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../contracts/src/physical-state.js";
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
export function startupResourceReady(device: StartupInspectionContext["device"]["value"], snapshot: StartupInspectionContext["definition"]["snapshot"], resource: ReferenceResource): boolean {
  const state = device.resources[resource], profile = snapshot.resource_profiles[resource], capability = device.capabilities[resource];
  return profile.capabilities.motion && profile.capabilities.counter && capability.knowledge === StateCertainty.Known && capability.value === true
    && state.resource_version !== null && state.reference.knowledge === StateCertainty.Known
    && (state.reference.value === ReferenceKind.Home || state.reference.value === ReferenceKind.Manual)
    && state.position.knowledge === StateCertainty.Known && state.board_position.knowledge === StateCertainty.Known
    && state.counter_source !== CounterSource.Unknown && state.position.value >= profile.min_position && state.position.value <= profile.max_position;
}
export function startupDependenciesReady(device: StartupInspectionContext["device"]["value"], resources: readonly ReferenceResource[]): boolean {
  const platform = resources.some(resource => resource === DeviceResource.X || resource === DeviceResource.Y || resource === DeviceResource.Z);
  return (!platform || (device.capabilities.PLATFORM.value === true && device.platform_version !== null))
    && (!resources.includes(DeviceResource.Syringe) || device.capabilities.VALVE.value === true)
    && (!resources.includes(DeviceResource.Water) || device.capabilities.PAR_SYRINGE_WATER.value === true);
}
type StartupResources = Pick<StartupInspectionContext, "definition" | "device" | "progress" | "required_resources">;
function motionEnabled(device: StartupResources["device"]["value"]): boolean {
  return device.comm_state === CommunicationState.Synced && device.communication_generation !== null && device.protocol_state_version !== null
    && device.mode === MotionMode.Idle && device.armed.knowledge === StateCertainty.Known && device.armed.value;
}
class StartupReadyContext {
  private constructor(private readonly context: StartupResources) {}
  static create(context: StartupResources, legacy: boolean): StartupReadyContext | null {
    const device = context.device.value, resources = context.required_resources;
    if (!legacy && resources.length === 0) return new StartupReadyContext(context);
    if (!motionEnabled(device)) return null;
    if (!resources.every(resource => startupResourceReady(device, context.definition.snapshot, resource))) return null;
    if (!startupDependenciesReady(device, resources)) return null;
    if (!legacy && resources.some(resource => device.board_enables?.[context.definition.snapshot.resource_profiles[resource].board]?.generation !== device.communication_generation)) return null;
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
export function startupReadiness(context: StartupResources, legacy: boolean) {
  if (context.device.value.unresolved_effects.length > 0 || (!legacy && (context.device.value.mode === MotionMode.Hold || context.device.value.mode === MotionMode.Fault))) return PauseReason.DeviceUnknown;
  return StartupReadyContext.create(context, legacy) ?? PauseReason.DeviceNotReady;
}
export function inspectStartup(input: StartupInspectionInput, fixed?: ValidatedTaskDefinition, legacy = false): StartupInspectionDecision {
  const context = StartupInspectionContext.create(input, fixed);
  const ready = startupReadiness(context, legacy);
  return typeof ready === "string" ? pause(context, ready === PauseReason.DeviceUnknown) : immutableCopy({ kind: StartupInspectionDecisionKind.Ready, next_progress: ready.complete() });
}
