import { EntityKind } from "../../../../../contracts/src/common.js";
import type { NonNegativeRationalValue } from "../../../../../contracts/src/inventory.js";
import type { LiquidPath } from "../../../../../contracts/src/liquid-path.js";
import { PhysicalBasis } from "../../../../../contracts/src/physical-state.js";
import type { StateCertainty } from "../../../../../contracts/src/physical-state.js";
import { EffectCommitPhase, singleMemberSettlementKey } from "../../../../../contracts/src/simulation-commit.js";
import type { SimulationEntityChange } from "../../../../../contracts/src/simulation-commit.js";
import { SimulationDeviceEntitySchema } from "../../../../../contracts/src/simulation-device.js";
import type { SimulationDeviceEntity } from "../../../../../contracts/src/simulation-device.js";
import { SimulationTaskEntitySchema } from "../../../../../contracts/src/simulation-task.js";
import type { SimulationTaskEntity } from "../../../../../contracts/src/simulation-task.js";
import { createValidator } from "../../../../../contracts/src/validation.js";
import { immutableCopy } from "../../../domain/collections.js";
import { requirePump } from "../../actions/pump-context-support.js";
import { projectSyringeSuccess } from "./water-syringe-motion.js";
import type { SyringePumpUnit, PumpDispatchBinding, SavedPumpObservation } from "./water-syringe-motion.js";

export type PumpTransition = Readonly<{ phase: EffectCommitPhase; action_result: null; input_event_ids: readonly string[]; settlement_keys: readonly [string];
  changes: readonly [Extract<SimulationEntityChange, { entity_kind: EntityKind.Task }>, Extract<SimulationEntityChange, { entity_kind: EntityKind.Device }>] }>;
const validTask = createValidator(SimulationTaskEntitySchema), validDevice = createValidator(SimulationDeviceEntitySchema);
export function pumpTransition(phase: EffectCommitPhase, unit: SyringePumpUnit, before: Readonly<{ task: SimulationTaskEntity; device: SimulationDeviceEntity }>,
  task: SimulationTaskEntity, device: SimulationDeviceEntity, input_event_ids: readonly string[]): PumpTransition {
  requirePump(validTask(task).valid && validDevice(device).valid);
  return immutableCopy({ phase, action_result: null, input_event_ids, settlement_keys: [singleMemberSettlementKey(unit.operation_id, phase)], changes: [
    { entity_kind: EntityKind.Task, entity_id: before.task.entity_id, expected_version: before.task.version, replacement: task },
    { entity_kind: EntityKind.Device, entity_id: before.device.entity_id, expected_version: before.device.version, replacement: device },
  ] });
}
export function settledDispenseDevice(context: Readonly<{ device: SimulationDeviceEntity; remaining: NonNegativeRationalValue;
  path: Extract<LiquidPath, { knowledge: StateCertainty.Known }> }>, current: SimulationDeviceEntity, unit: SyringePumpUnit,
  binding: PumpDispatchBinding, saved: SavedPumpObservation, commit_id: string): SimulationDeviceEntity {
  const previous = context.path, { device: projected, evidence } = projectSyringeSuccess(context.device, current, unit, binding, saved, commit_id);
  const version = projected.value.device_state_version, liquidVersion = projected.value.liquid_path.version, skip = previous.skip_basis;
  const liquid_path = { ...previous, version: liquidVersion, syringe_contents: { ...previous.syringe_contents,
    value: { ...previous.syringe_contents.value, volume_nl: context.remaining }, basis: PhysicalBasis.CommandDerived,
    evidence_ids: [...new Set([...previous.syringe_contents.evidence_ids, evidence.event_id])], device_state_version: version },
    skip_basis: skip !== null && skip.liquid_path_version === previous.version && previous.invalidated_by === null ? { ...skip, liquid_path_version: liquidVersion } : skip,
    evidence_ids: [...new Set([...previous.evidence_ids, evidence.event_id])] };
  return { ...projected, value: { ...projected.value, liquid_path } };
}
