import { DeviceResource } from "../../../../contracts/src/device.js";
import { MotionMode, ReferenceKind, type ResourceState } from "../../../../contracts/src/device-results.js";
import { CalibrationEvidenceKind, type CalibrationEvidence } from "../../../../contracts/src/calibration-disposition.js";
import type { FieldHandoverDraft } from "../../../../contracts/src/field-handover.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { ObservationKind } from "../../../../contracts/src/journal.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import type { SimulationDevice, SimulationDeviceEntity } from "../../../../contracts/src/simulation-device.js";
import { sameValue } from "../../domain/collections.js";
import type { DurableFact } from "./business-commit-state.js";

type Payload = FieldHandoverDraft["payload"];
export function fieldHomeMatches(device: SimulationDevice, platform: NonNullable<Payload["declaration"]["platform"]>): boolean {
  const { X, Y, Z } = device.resources;
  return device.platform_version === platform.version
    && X.resource_version === platform.x_version && Y.resource_version === platform.y_version && Z.resource_version === platform.z_version
    && [X, Y, Z].every(axis => axis.reference.value === ReferenceKind.Home && axis.position.value === 0 && axis.stopped.value === true)
    && X.board_position.value === 0 && Y.board_position.value === 0 && Z.board_position.value === platform.z_counter;
}
function platformReady(value: SimulationDevice, platform: Payload["declaration"]["platform"]) { return !platform || fieldHomeMatches(value, platform); }
function stoppedSystem(value: SimulationDevice) {
  return value.mode === MotionMode.Unarmed && value.armed.value === false || value.mode === MotionMode.Idle && value.armed.value === true;
}
export function buildFieldHandover(device: SimulationDeviceEntity, valve: ResourceState, event_id: string, payload: Payload): FieldHandoverDraft {
  const { value } = device, d = payload.declaration, syringe = value.resources.SYRINGE;
  if (value.mock || payload.initial_snapshot_hash !== value.snapshot_hash || value.communication_generation !== payload.communication_generation || device.entity_id !== payload.device_id
    || !stoppedSystem(value) || value.unresolved_effects.length
    || syringe.resource_version !== d.syringe_version || syringe.position.value !== payload.empty_position || syringe.board_position.value !== d.syringe_counter
    || syringe.stopped.value !== true || (syringe.reference.value !== ReferenceKind.Manual && syringe.reference.value !== ReferenceKind.Home)
    || !platformReady(value, d.platform)
    || valve.resource_version !== d.valve_version || valve.output_us !== d.outlet_us || valve.busy || valve.fault_code !== "NONE")
    throw new Error("当前设备状态与现场交接不符。");
  const v = value.device_state_version + 1, prior = value.liquid_path;
  const sources = payload.lower_confirmation ? [payload.lower_confirmation, d.declaration_id, event_id] : [d.declaration_id, event_id];
  const known = { knowledge: StateCertainty.Known as const, device_state_version: v, candidate: null, unknown_reason: null };
  const replacement = { ...device, version: device.version + 1, value: { ...value, device_state_version: v,
    liquid_path: { ...prior, knowledge: StateCertainty.Known as const, version: prior.version + 1, last_source: null, last_completed_action: null, skip_basis: null,
      evidence_ids: sources, syringe_contents: { ...known, basis: payload.lower_confirmation ? PhysicalBasis.CommandDerived : PhysicalBasis.OperatorDeclared, evidence_ids: sources,
        value: { volume_nl: { numerator: "0", denominator: "1" }, source_id: null, batch_id: null } },
      valve: { valve_version: valve.resource_version, output_us: { ...known, value: valve.output_us, basis: PhysicalBasis.BoardReported, evidence_ids: [event_id] } } } } };
  return { event_type: JournalEventType.FieldHandover, commit_id: d.declaration_id, correlation: { operation_id: d.declaration_id,
    communication_generation: payload.communication_generation }, input_event_ids: [event_id], settlement_keys: [],
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: device.version, replacement }], payload };
}
export function fieldHandoverMatches(device: SimulationDeviceEntity | undefined, fact: DurableFact | undefined, draft: FieldHandoverDraft,
  operations: (id: string) => ReadonlyMap<string, DurableFact>, limit?: CalibrationEvidence): boolean {
  if (!device || fact?.draft.event_type !== JournalEventType.DeviceObservation || fact.service_instance_id !== draft.payload.service_instance_id) return false;
  const saved = fact.draft.payload, obs = saved.observation;
  if (obs.kind !== ObservationKind.ResourceState || obs.resource !== DeviceResource.Valve
    || saved.observed_communication_generation !== draft.payload.communication_generation) return false;
  const sent = [...operations(saved.operation_id).values()].find(f => f.draft.event_type === JournalEventType.SendIntent)?.draft;
  if (sent?.event_type !== JournalEventType.SendIntent || sent.payload.snapshot_refs.config_hash !== draft.payload.declaration.snapshot_hash) return false;
  if (draft.payload.lower_confirmation && (limit?.kind !== CalibrationEvidenceKind.EmptyLimit || limit.request_id !== draft.payload.lower_confirmation
    || limit.limit.lower !== draft.payload.empty_position || limit.device_id !== device.entity_id)) return false;
  try { return sameValue(draft, buildFieldHandover(device, obs.state, fact.receipt.event_id, draft.payload)); }
  catch { return false; }
}
