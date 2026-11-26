import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { EntityKind } from "../../../../contracts/src/common.js";
import { FieldManifestSchema } from "../../../../contracts/src/field-manifest.js";
import type { Static } from "@sinclair/typebox";
import { snapshotSourceBindings } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema } from "../../../../contracts/src/runtime-initialization.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationOperation, type SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { StandaloneCleanRoute } from "../../../../contracts/src/simulation-snapshot.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { PhysicalBasis, StateCertainty } from "../../../../contracts/src/physical-state.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { initialSourceInventory } from "../../domain/lab-source-validation.js";
import { cleaningWasteIds, validRuntimeCatalogReferences, validLayoutPositions } from "../../domain/runtime-data-references.js";
import { sameValue } from "../../domain/collections.js";
import { validateSimulationSnapshotInput } from "../simulation/snapshot-validation.js";
import { createInitialSimulationDevice } from "../simulation/initial-device.js";

const validate = createValidator(FieldManifestSchema);
type FieldManifest = Static<typeof FieldManifestSchema>;
export const FIELD_HANDOVER_PATH = "config/field-handover.json";

function cleanStrategy(config: Parameters<typeof cleaningWasteIds>[0]["actions"]["standalone_clean"]) {
  const { period_us, intake_duty_u16, dispense_duty_u16, ...strategy } = config;
  return { ...strategy, intake_us: Math.round(intake_duty_u16 * period_us / 65535),
    dispense_us: Math.round(dispense_duty_u16 * period_us / 65535) };
}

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
    || catalog.sources.some(s => remaining_nl[s.source_id] === undefined
      || (s.capacity_ml !== null && BigInt(remaining_nl[s.source_id]!) > BigInt(Math.floor(s.capacity_ml * 1e6)))))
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
  if (snapshot.standalone_clean_acceptance) {
    if (config.actions.standalone_clean_route !== StandaloneCleanRoute.SyringeOnly
      || snapshot.actions.standalone_clean_route !== StandaloneCleanRoute.SyringeOnly
      || !sameValue(snapshot.actions.standalone_clean, cleanStrategy(config.actions.standalone_clean)))
      throw new Error("独立清洗策略与现场验收快照不匹配。");
  }
  const attached = snapshot.attached_clean_acceptance;
  if (!attached) return;
  const { cycles, ...pre } = config.actions.pre_clean;
  if (config.actions.attached_clean_route !== StandaloneCleanRoute.SyringeOnly
    || snapshot.actions.attached_clean_route !== StandaloneCleanRoute.SyringeOnly || !snapshot.actions.needle_transfer_valve
    || !sameValue(snapshot.actions.pre_clean, { ...cleanStrategy(pre), cycles })
    || !sameValue(snapshot.actions.post_clean, cleanStrategy(config.actions.post_clean))
    || Object.values(attached).some(acceptance => !acceptance
      || !snapshot.sources.some(source => source.source_id === acceptance.source_id && source.active && source.kind === SourceContainerKind.Grid)
      || !snapshot.layout.targets.some(target => target.tube_id === acceptance.target_tube)))
    throw new Error("附属清洗策略或容器范围与现场验收快照不匹配。");
}

export async function readFieldBundle(path: string) {
  const checked = validate(JSON.parse(await readFile(path, "utf8")));
  if (!checked.valid) throw new Error("现场清单结构无效。");
  const { config, layout, catalog, snapshot, evidence_id, remaining_nl, handover } = checked.value;
  const inventory = validateFieldBaseline(checked.value);
  validateFieldAcceptance(checked.value);
  const empty = createInitialSimulationDevice(snapshot.device_id);
  const device = { ...empty, value: { ...empty.value, mock: false as const, device_mode: DeviceMode.PicoField as const,
    hardware_verified: true as const, snapshot_hash: snapshot.content_hash } };
  const zero = { numerator: "0", denominator: "1" };
  const draft: SimulationInitializationDraft = { event_type: JournalEventType.FieldInitialized, commit_id: randomUUID(), correlation: { operation_id: randomUUID() },
    input_event_ids: [], settlement_keys: [], payload: { operation: SimulationOperation.Initialize, mock: false, snapshot, initialization_evidence_id: evidence_id },
    changes: [{ entity_kind: EntityKind.Device, entity_id: snapshot.device_id, expected_version: 0, replacement: device },
      ...catalog.sources.map(source => ({ entity_kind: EntityKind.Inventory as const, entity_id: source.source_id, expected_version: 0 as const,
        replacement: { entity_kind: EntityKind.Inventory as const, entity_id: source.source_id, version: 1 as const,
          value: { schema_version: 1 as const, mock: false, source_id: source.source_id, batch_id: source.batch_id, reserved: zero,
            device_state_version: null, remaining: { numerator: remaining_nl[source.source_id]!, denominator: "1" }, knowledge: StateCertainty.Known as const,
            basis: PhysicalBasis.OperatorDeclared as const, evidence_ids: [evidence_id], candidate: null, unknown_reason: null, unresolved_effects: [] } } }))] };
  return { config, layout, catalog, inventory, snapshot, draft, handover };
}
