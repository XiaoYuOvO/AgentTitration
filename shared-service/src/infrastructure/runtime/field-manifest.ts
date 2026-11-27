import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { initialExecutionInventory } from "../persistence/lab-inventory-ledger.js";
import { EntityKind } from "../../../../contracts/src/common.js";
import { FieldManifestSchema } from "../../../../contracts/src/field-manifest.js";
import type { Static } from "@sinclair/typebox";
import { snapshotSourceBindings } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema } from "../../../../contracts/src/runtime-initialization.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationOperation, type SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { initialSourceInventory } from "../../domain/lab-source-validation.js";
import { cleaningWasteIds, validRuntimeCatalogReferences, validLayoutPositions } from "../../domain/runtime-data-references.js";
import { sameValue } from "../../domain/collections.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";
import { createInitialSimulationDevice } from "../simulation/initial-device.js";
import { validateCalibrationRecord } from "./runtime-calibration-records.js";

const validate = createValidator(FieldManifestSchema);
type FieldManifest = Static<typeof FieldManifestSchema>;
function quantity(amount: FieldManifest["remaining_nl"][string]) {
  return typeof amount === "string" ? { numerator: amount, denominator: "1" } : amount;
}
export const FIELD_HANDOVER_PATH = "config/field-handover.json";

function validateFieldBaseline({ config, layout, catalog, snapshot, remaining_nl }: FieldManifest) {
  const { fixed_source_bindings, ...geometry } = layout;
  const inventory = { schema_version: 1 as const, inventories: catalog.sources.map(s => initialSourceInventory(s.source_id)) };
  if (!validateSimulationSnapshotInput(snapshot).valid || !createValidator(InitialInventoryViewSchema)(inventory).valid
    || config.serial.device_instance_id !== snapshot.instance_id || config.data.simulation_device_id !== snapshot.device_id
    || !config.devices.hardware_verified || !sameValue(config.devices.resources, snapshot.resource_profiles)
    || (config.devices.profile_version !== undefined && config.devices.profile_version !== snapshot.profile_version)
    || !sameValue(snapshot.layout, geometry) || !sameValue(snapshot.bindings, snapshotSourceBindings(fixed_source_bindings))
    || !sameValue(snapshot.sources, catalog.sources) || !validLayoutPositions(layout, cleaningWasteIds(config))
    || !validRuntimeCatalogReferences(catalog, inventory, layout) || Object.keys(remaining_nl).length !== catalog.sources.length
    || catalog.sources.some(s => {
      const amount = remaining_nl[s.source_id];
      if (amount === undefined) return true;
      const value = quantity(amount);
      return value !== null && s.capacity_ml !== null && BigInt(value.numerator) > BigInt(Math.floor(s.capacity_ml * 1e6)) * BigInt(value.denominator);
    }))
    throw new Error("现场设备、布局、来源或库存声明不匹配。");
  return inventory;
}

function validateFieldAcceptance({ config, snapshot }: FieldManifest) {
  for (const [pump, calibration] of Object.entries(config.calibration)) {
    const saved = snapshot.calibrations[pump as keyof typeof snapshot.calibrations];
    const { hardware_verified, ...configured } = calibration;
    if (snapshot.acceptance[pump as keyof typeof snapshot.acceptance]
      && (!hardware_verified || !sameValue(saved, configured)))
      throw new Error("现场泵标定与固定快照不匹配。");
  }
}

export async function readFieldBundle(path: string) {
  const checked = validate(JSON.parse(await readFile(path, "utf8")));
  if (!checked.valid) throw new Error("现场清单结构无效。");
  const { config, layout, catalog, snapshot, evidence_id, remaining_nl, handover, calibration_records } = checked.value;
  if (calibration_records) validateCalibrationRecord(calibration_records);
  const inventory = validateFieldBaseline(checked.value);
  validateFieldAcceptance(checked.value);
  const empty = createInitialSimulationDevice(snapshot.device_id);
  const device = { ...empty, value: { ...empty.value, mock: false as const, device_mode: DeviceMode.PicoField as const,
    hardware_verified: true as const, snapshot_hash: snapshot.content_hash } };
  const inventories = catalog.sources.map(source => {
    const empty = initialExecutionInventory(source, false);
    const amount = quantity(remaining_nl[source.source_id] ?? null);
    const declared = amount === null ? empty : { ...empty, value: { ...empty.value, remaining: amount,
      knowledge: StateCertainty.Known as const, basis: PhysicalBasis.OperatorDeclared as const, evidence_ids: [evidence_id], unknown_reason: null } };
    return { entity_kind: EntityKind.Inventory as const, entity_id: source.source_id, expected_version: 0 as const, replacement: declared };
  });
  const draft: SimulationInitializationDraft = { event_type: JournalEventType.FieldInitialized, commit_id: randomUUID(), correlation: { operation_id: randomUUID() },
    input_event_ids: [], settlement_keys: [], payload: { operation: SimulationOperation.Initialize, mock: false, snapshot, initialization_evidence_id: evidence_id },
    changes: [{ entity_kind: EntityKind.Device, entity_id: snapshot.device_id, expected_version: 0, replacement: device },
      ...inventories] };
  return { config, layout, catalog, inventory, snapshot, draft, handover, calibration_records };
}
