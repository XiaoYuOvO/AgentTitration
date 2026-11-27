import { ReferenceKind } from "../../../../contracts/src/device-results.js";
import { DeviceResource } from "../../../../contracts/src/device.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { CoordinateUnit } from "../../../../contracts/src/layout.js";
import { SourceContainerKind } from "../../../../contracts/src/sources.js";
import { createHash } from "node:crypto";
import { Board, type ReferenceResource } from "../../../../contracts/src/device.js";
import type { Calibration } from "../../../../contracts/src/simulation.js";
import { createSimulationProfile } from "../../../../contracts/src/simulation.js";
import { AxisDirection, type CleanStrategyConfiguration, type ResourceConfiguration, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { canonicalJson } from "../persistence/canonical-json.js";

export enum SimulationSnapshotVariant {
  Manual = "manual",
  NoReference = "no_reference",
  LargeTarget = "large_target",
}
const variants = {
  manual: { profile: 11, config: 12, layout: 21, reference: ReferenceKind.Manual, capacity: 3 },
  no_reference: { profile: 15, config: 14, layout: 21, reference: ReferenceKind.None, capacity: 3 },
  large_target: { profile: 11, config: 13, layout: 22, reference: ReferenceKind.Manual, capacity: 10 },
} as const;
const snapshots = new Map<SimulationSnapshotVariant, SimulationSnapshot>();
const fixtureId = (id: number): string => `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;

function contentHash(content: Omit<SimulationSnapshot, "content_hash">): string {
  return createHash("sha256").update(canonicalJson(content), "utf8").digest("hex");
}

function freezeNested(value: object): void {
  for (const child of Object.values(value)) {
    if (child !== null && typeof child === "object") freezeNested(child);
  }
  Object.freeze(value);
}

export function hasValidSimulationSnapshotHash(snapshot: SimulationSnapshot): boolean {
  const { content_hash, ...content } = snapshot;
  return content_hash === contentHash(content);
}

export function createSimulationSnapshot(variant: SimulationSnapshotVariant = SimulationSnapshotVariant.Manual): SimulationSnapshot {
  if (typeof variant !== "string" || !Object.hasOwn(variants, variant)) throw new TypeError("模拟快照变体无效。");
  const cached = snapshots.get(variant);
  if (cached !== undefined) return cached;
  const selected = variants[variant];
  const profile = createSimulationProfile();
  function resource(
    name: ReferenceResource, board: Board, channels: number[], direction: AxisDirection = AxisDirection.Positive,
    numerator = "1", denominator = "1",
  ): ResourceConfiguration {
    const limits = profile.resources[name];
    return {
      board, channels, direction, logic_to_steps: { numerator, denominator },
      min_position: limits.min_position, max_position: limits.max_position, max_delta: limits.max_delta,
      min_speed: limits.min_speed, max_speed: limits.max_speed,
      speed_raw: 500, operation_timeout_ms: profile.protocol.max_operation_ms,
      ref_kind: selected.reference, home_group: name === DeviceResource.Z || name === DeviceResource.X || name === DeviceResource.Y ? name : null,
      capabilities: {
        motion: true, manual_reference: true, home: name === DeviceResource.Z || name === DeviceResource.X || name === DeviceResource.Y,
        abort: name === DeviceResource.Syringe || name === DeviceResource.Water || name === DeviceResource.Uv,
        stop_feedback: true, counter: true,
      },
    };
  }
  function calibration(id: number, referenceNl: string): Calibration {
    return {
      calibration_id: fixtureId(id), version: 1,
      reference_nl: referenceNl, reference_steps: "200000", basis: "simulation_fixture",
    };
  }
  function clean(): CleanStrategyConfiguration {
    return {
      waste_id: fixtureId(32), intake_us: profile.valve.intake_us, dispense_us: profile.valve.dispense_us,
      valve_settle_ms: 500, before_dispense_wait_ms: 500,
      aspirate: { delta_steps: 200_000, speed_raw: 1500 },
      syringe_dispense: { delta_steps: -200_000, speed_raw: 1080 },
      water_dispense: { delta_steps: 100_000, speed_raw: 1080 },
    };
  }
  const content: Omit<Extract<SimulationSnapshot, { device_mode: DeviceMode.Simulated }>, "content_hash"> = {
    schema_version: 1, device_mode: DeviceMode.Simulated, hardware_verified: false,
    profile_id: fixtureId(selected.profile), profile_version: profile.profile_version,
    config_id: fixtureId(selected.config), config_version: 1,
    layout: {
      schema_version: 1, layout_id: fixtureId(selected.layout), version: 1, coordinate_unit: CoordinateUnit.Millimetre,
      source_grid: { origin: { x: 0, y: 1.6817 }, x_vector: { x: 30.50837, y: 0 }, y_vector: { x: 0, y: 33.6206 } },
      targets: [{ tube_id: 0, x: 241.019813, y: 6.7268, depth_z: 1, capacity_ml: selected.capacity, camera_position_id: fixtureId(31) }],
      camera_positions: [{ camera_position_id: fixtureId(31), position: 0 }],
      waste_positions: [{ waste_id: fixtureId(32), x: 222.718476, y: 6.7268, depth_z: 2 }],
    },
    sources: [
      { schema_version: 1, source_id: fixtureId(41), version: 1, kind: SourceContainerKind.Grid, batch_id: fixtureId(51), grid: { x: 0, y: 0 }, capacity_ml: 10, active: true },
      { schema_version: 1, source_id: fixtureId(42), version: 1, kind: SourceContainerKind.Grid, batch_id: fixtureId(52), grid: { x: 1, y: 0 }, capacity_ml: 10, active: true },
      { schema_version: 1, source_id: fixtureId(43), version: 1, kind: SourceContainerKind.Fixed, batch_id: null, grid: null, capacity_ml: 100, active: true },
      { schema_version: 1, source_id: fixtureId(44), version: 1, kind: SourceContainerKind.Fixed, batch_id: null, grid: null, capacity_ml: 100, active: true },
    ],
    calibrations: {
      SYRINGE: calibration(71, "5000000"), WATER: calibration(72, "3500000"), UV: calibration(73, "3500000"),
    },
    actions: {
      transfer_valve: { intake_us: profile.valve.intake_us, dispense_us: profile.valve.dispense_us, settle_ms: 500 },
      syringe_capacity_nl: "5000000", dropwise_portions: 10, dropwise_interval_ms: 1000,
      pre_clean: { ...clean(), cycles: 1 }, post_clean: clean(), standalone_clean: clean(),
      shake: { half_stroke_steps: 100, speed_raw: 4000, dwell_ms: 0 }, vision_final_review_timeout_ms: 10_000,
    },
    bindings: { valve_water: fixtureId(43), syringe_clean: fixtureId(43), water_pump: fixtureId(43), uv_pump: fixtureId(44) },
    resource_profiles: {
      X: resource(DeviceResource.X, Board.B1, [0, 1], AxisDirection.Negative, "39729", "8"),
      Y: resource(DeviceResource.Y, Board.B1, [2], AxisDirection.Negative, "25092", "5"),
      Z: resource(DeviceResource.Z, Board.B1, [3], AxisDirection.Positive, "104550", "1"),
      SYRINGE: resource(DeviceResource.Syringe, Board.B2, [0]), WATER: resource(DeviceResource.Water, Board.B2, [1]),
      CAMERA: resource(DeviceResource.Camera, Board.B2, [2]), RACK: resource(DeviceResource.Rack, Board.B2, [3]), UV: resource(DeviceResource.Uv, Board.B2, [4]),
    },
  };
  const snapshot: SimulationSnapshot = { ...content, content_hash: contentHash(content) };
  freezeNested(snapshot);
  snapshots.set(variant, snapshot);
  return snapshot;
}
