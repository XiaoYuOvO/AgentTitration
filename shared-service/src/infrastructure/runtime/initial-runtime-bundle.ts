import { randomUUID } from "node:crypto";
import { EntityKind } from "../../../../contracts/src/common.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import type { ReferenceResource } from "../../../../contracts/src/device.js";
import { LayoutSchema } from "../../../../contracts/src/layout.js";
import type { Layout, LayoutGeometry } from "../../../../contracts/src/layout.js";
import { InitialInventoryViewSchema, SourceCatalogSchema } from "../../../../contracts/src/runtime-initialization.js";
import type { InitialInventoryView, SourceCatalog } from "../../../../contracts/src/runtime-initialization.js";
import { ConfigurationBasis, INITIAL_RUNTIME_PATHS, ServiceConfigSchema } from "../../../../contracts/src/service-config.js";
import type { UnverifiedResourceConfiguration, ServiceConfig } from "../../../../contracts/src/service-config.js";
import { createDefaultVisionRecording } from "../../../../contracts/src/vision-project.js";
import { JournalEventType } from "../../../../contracts/src/journal-schema.js";
import { SimulationOperation } from "../../../../contracts/src/simulation-commit.js";
import type { SimulationInitializationDraft } from "../../../../contracts/src/simulation-commit.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { initialSourceInventory } from "../../domain/lab-source-validation.js";
import { cleaningWasteIds, validRuntimeCatalogReferences, validLayoutPositions } from "../../domain/runtime-data-references.js";
import { createInitialSimulationDevice } from "../simulation/initial-device.js";
import { createSimulationInventories } from "../simulation/inventory-fixture.js";
import { createSimulationSnapshot } from "../simulation/snapshot-fixture.js";

const validateConfig = createValidator(ServiceConfigSchema);
const validateLayout = createValidator(LayoutSchema);
const validateCatalog = createValidator(SourceCatalogSchema);
const validateInventory = createValidator(InitialInventoryViewSchema);

function copyLayout(layout: ReturnType<typeof createSimulationSnapshot>["layout"]): LayoutGeometry {
  const { fixture_use: usage, ...copy } = structuredClone(layout);
  return { ...copy, targets: [...copy.targets], camera_positions: [...copy.camera_positions], waste_positions: [...copy.waste_positions],
    ...(usage && { fixture_use: { ...usage, liquids: [...usage.liquids], tube_notes: [...usage.tube_notes] } }) };
}

export function createInitialRuntimeBundle() {
  const snapshot = createSimulationSnapshot(), water = randomUUID(), uv = randomUUID(), camera = randomUUID();
  const evidence_id = randomUUID(), device = createInitialSimulationDevice(randomUUID()), inventories = createSimulationInventories(evidence_id);
  const waste_positions = Array.from({ length: 15 }, (_, index) => ({ waste_id: randomUUID(), x: 7.3, y: 0.2 + index * 0.55, depth_z: 2 }));
  const layout: Layout = { ...copyLayout(snapshot.layout), layout_id: randomUUID(),
    targets: Array.from({ length: 15 }, (_, tube_id) => ({ tube_id, x: 7.9, y: 0.2 + tube_id * 0.55, depth_z: 1, capacity_ml: 3, camera_position_id: camera })),
    camera_positions: [{ camera_position_id: camera, position: 0 }], waste_positions,
    fixed_source_bindings: { valve_water: water, syringe_clean: water, water_pump: water, uv_pump: uv } };
  const catalog: SourceCatalog = { schema_version: 1, drugs: [], batches: [], sources: [water, uv].map(source_id => ({
    schema_version: 1, source_id, version: 1, kind: SourceContainerKind.Fixed, batch_id: null, grid: null, capacity_ml: null, active: true })) };
  const inventory: InitialInventoryView = { schema_version: 1, inventories: [water, uv].map(initialSourceInventory) };
  function resource(name: ReferenceResource): UnverifiedResourceConfiguration {
    const profile = snapshot.resource_profiles[name];
    return { board: profile.board, channels: [...profile.channels], direction: profile.direction, logic_to_steps: { ...profile.logic_to_steps },
      min_position: null, max_position: null, min_speed: null, max_speed: null, max_delta: null, operation_timeout_ms: null,
      capabilities: { motion: false, manual_reference: false, home: false, abort: false, stop_feedback: false, counter: false } };
  }
  const calibration = (name: keyof typeof snapshot.calibrations) => ({ ...snapshot.calibrations[name], calibration_id: randomUUID(),
    basis: ConfigurationBasis.HistoricalCandidate as const, hardware_verified: false as const });
  const clean = () => ({ waste_id: waste_positions[0]!.waste_id, intake_duty_u16: 1635, dispense_duty_u16: 4918, period_us: 20000,
    valve_settle_ms: 500, before_dispense_wait_ms: 500, aspirate: { delta_steps: 200000, speed_raw: 1500 },
    syringe_dispense: { delta_steps: -200000, speed_raw: 1080 }, water_dispense: { delta_steps: 100000, speed_raw: 1080 } });
  const config: ServiceConfig = { schema_version: 1,
    data: { layout_path: INITIAL_RUNTIME_PATHS.layout, catalog_path: INITIAL_RUNTIME_PATHS.catalog, inventory_path: INITIAL_RUNTIME_PATHS.inventory,
      simulation_snapshot_path: INITIAL_RUNTIME_PATHS.simulation, simulation_device_id: device.entity_id, format_version: 1 }, serial: { device_instance_id: null, baud_rate: 115200 },
    devices: { basis: ConfigurationBasis.HistoricalCandidate, hardware_verified: false,
      resources: { X: resource(DeviceResource.X), Y: resource(DeviceResource.Y), Z: resource(DeviceResource.Z),
        SYRINGE: resource(DeviceResource.Syringe), WATER: resource(DeviceResource.Water), UV: resource(DeviceResource.Uv),
        CAMERA: resource(DeviceResource.Camera), RACK: resource(DeviceResource.Rack) } },
    calibration: { SYRINGE: calibration(DeviceResource.Syringe), WATER: calibration(DeviceResource.Water), UV: calibration(DeviceResource.Uv) },
    actions: { syringe_capacity_nl: "5000000", dropwise_portions: 10, dropwise_interval_ms: 1000,
      pre_clean: { ...clean(), cycles: 1 }, post_clean: clean(), standalone_clean: clean(), shake: { half_stroke_steps: 100, speed_raw: 4000, dwell_ms: 0 } },
    vision: { executable: null, working_directory: null, model_directory: null, args: [], launch_in_mock: false },
    media: { artifacts_path: INITIAL_RUNTIME_PATHS.artifacts, video_encoder: null, image_sampling: null, recording_defaults: createDefaultVisionRecording() },
    timeouts: { service_connect_timeout_ms: 10000, vision_ready_timeout_ms: 60000, vision_heartbeat_interval_ms: 1000,
      vision_heartbeat_timeout_ms: 5000, vision_final_review_timeout_ms: 10000, mcp_wait_timeout_ms: 30000, max_client_wait_timeout_ms: 120000 },
    limits: { max_actions: 1000, max_count: 10000, max_wait_ms: 86400000, message_bytes: 1048576, import_bytes: 16777216,
      import_records: 10000, page_default: 50, page_max: 200, ws_frames: 512, ws_bytes: 8388608, device_queue: 128,
      request_records: 100000, emergency_records: 256, clients: 32 },
    persistence: { detail_retention_days: 90, maintenance_interval_ms: 3600000, snapshot_record_count: 1000, snapshot_interval_ms: 30000 },
    access: { mcp_native_enabled: false, vision_native_allowed: false }, editors: { xlsx_executable: null, xlsx_args: [] } };
  if (!validateConfig(config).valid || !validateLayout(layout).valid || !validateCatalog(catalog).valid || !validateInventory(inventory).valid
    || !validLayoutPositions(layout, cleaningWasteIds(config)) || !validRuntimeCatalogReferences(catalog, inventory, layout)) throw new Error("Invalid initial runtime bundle.");
  const draft: SimulationInitializationDraft = { event_type: JournalEventType.SimulationInitialized, commit_id: randomUUID(),
    correlation: { operation_id: randomUUID() }, input_event_ids: [], settlement_keys: [],
    payload: { operation: SimulationOperation.Initialize, mock: true, initialization_evidence_id: evidence_id, snapshot },
    changes: [{ entity_kind: EntityKind.Device, entity_id: device.entity_id, expected_version: 0, replacement: device },
      ...inventories.map(entry => ({ entity_kind: EntityKind.Inventory as const, entity_id: entry.entity_id, expected_version: 0 as const, replacement: { ...entry, version: 1 as const } }))] };
  return { config, layout, catalog, inventory, snapshot, draft };
}
