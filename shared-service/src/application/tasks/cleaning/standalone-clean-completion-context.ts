import { CleanStage, TransferLocationKind } from "../../../../../contracts/src/action-subprogress.js";
import { DeviceResource } from "../../../../../contracts/src/device.js";
import { ReferenceKind } from "../../../../../contracts/src/device-results.js";
import { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { sameValue } from "../../../domain/collections.js";
import { cleanLiftSourcesMatch } from "../../actions/clean-position.js";
import type { ActionContext } from "../../actions/action-command.js";
import { StandaloneCleanContext, requireStandaloneClean as check } from "../../actions/standalone-clean-context.js";
import { isAxisAtPosition, valveReady } from "../../actions/valve-context-support.js";
import { parallelPumpDependencyVersions } from "../../actions/water-transfer-dependencies.js";

export type StandaloneCleanCompletionInput = Pick<ActionContext, "task" | "device" | "now_ms">;
function readyPumps(context: StandaloneCleanContext): void {
  for (const resource of [DeviceResource.Syringe, DeviceResource.Water] as const) {
    const pump = context.device.value.resources[resource], capability = context.device.value.capabilities[resource], profile = context.definition.snapshot.resource_profiles[resource];
    check(capability.knowledge === StateCertainty.Known && capability.value && profile.capabilities.motion && pump.resource_version !== null);
    check(pump.reference.knowledge === StateCertainty.Known && pump.reference.value !== ReferenceKind.None && pump.position.knowledge === StateCertainty.Known
      && pump.stopped.knowledge === StateCertainty.Known && pump.stopped.value);
    check(pump.position.value >= profile.min_position && pump.position.value <= profile.max_position);
  }
}
export class StandaloneCleanCompletionContext {
  private constructor(readonly before: StandaloneCleanContext, readonly path: Extract<ActionContext["device"]["value"]["liquid_path"], { knowledge: StateCertainty.Known }>,
    readonly timestamp: string) { Object.freeze(this); }
  static create(input: StandaloneCleanCompletionInput): StandaloneCleanCompletionContext {
    const context = StandaloneCleanContext.create(input), { progress, device, definition } = context;
    check(progress.stage === CleanStage.Done && progress.deadline_at === null && progress.cycle_index + 1 === progress.cycle_count);
    check(cleanLiftSourcesMatch(context) && sameValue(progress.dependency_versions, parallelPumpDependencyVersions(device, progress.dependency_versions.sources)));
    const path = device.value.liquid_path;
    check(valveReady(device) && path.knowledge === StateCertainty.Known && path.valve.valve_version !== null
      && BigInt(path.syringe_contents.value.volume_nl.numerator) === 0n);
    readyPumps(context);
    const target = definition.resolvePosition({ kind: TransferLocationKind.Waste, waste_id: progress.waste_id });
    check(isAxisAtPosition(device, DeviceResource.X, target.x_steps) && isAxisAtPosition(device, DeviceResource.Y, target.y_steps) && isAxisAtPosition(device, DeviceResource.Z, 0));
    const date = new Date(input.now_ms); check(Number.isSafeInteger(input.now_ms) && Number.isFinite(date.getTime()));
    return new StandaloneCleanCompletionContext(context, path, date.toISOString());
  }
}
