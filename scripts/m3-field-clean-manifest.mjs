import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createInitialRuntimeBundle } from "../dist/shared-service/src/infrastructure/runtime/initial-runtime-bundle.js";
import { defaultXyMmPerStep } from "../dist/contracts/src/layout-fixtures.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";

export function fieldPoint(xSteps, ySteps) {
  return { x: Number((xSteps * defaultXyMmPerStep.X).toFixed(6)), y: Number((ySteps * defaultXyMmPerStep.Y).toFixed(6)) };
}

export function cleanManifest(instance, evidence, waterNl) {
  const { config, snapshot: base } = createInitialRuntimeBundle();
  const { content_hash, ...snapshot } = structuredClone(base);
  const [target] = snapshot.layout.targets, [waste] = snapshot.layout.waste_positions;
  Object.assign(waste, { ...fieldPoint(1500, 36000), depth_z: 176000 });
  Object.assign(target, { ...fieldPoint(40588, 37493), depth_z: 259200 });
  const limits = { X: [-40893, 0, 120, 200, "XY"], Y: [-40301, 0, 120, 200, "XY"],
    Z: [0, 300200, 1200, 1200, "Z"], SYRINGE: [0, 292000, 360, 360, null] };
  for (const [name, [min, max, speed, maxSpeed, group]] of Object.entries(limits)) {
    Object.assign(snapshot.resource_profiles[name], { logic_to_steps: { numerator: "1", denominator: "1" },
      min_position: min, max_position: max, max_delta: max - min, min_speed: 1, max_speed: maxSpeed, speed_raw: speed,
      operation_timeout_ms: 60000, home_group: group });
    Object.assign(snapshot.resource_profiles[name].capabilities, { home: group !== null, abort: false });
  }
  Object.assign(snapshot, { device_mode: "pico_field", hardware_verified: true, instance_id: instance,
    device_id: config.data.simulation_device_id, firmware_version: "at-field.1", profile_version: 2,
    sources: base.sources.filter(source => !source.grid),
    acceptance: Object.fromEntries(["PLATFORM", "X", "Y", "Z", "SYRINGE", "VALVE"].map(name => [name, evidence])) });
  config.serial.device_instance_id = instance;
  config.devices = { basis: "field_acceptance", hardware_verified: true, resources: snapshot.resource_profiles };
  Object.assign(snapshot.calibrations.SYRINGE, { calibration_id: randomUUID(), basis: "field_acceptance",
    reference_steps: "162000", reference_nl: "3087307" });
  config.calibration.SYRINGE = { ...snapshot.calibrations.SYRINGE, hardware_verified: true };
  for (const actions of [snapshot.actions, config.actions]) {
    actions.standalone_clean_route = actions.attached_clean_route = "syringe_only";
    for (const name of ["pre_clean", "post_clean", "standalone_clean"]) {
      const strategy = actions[name];
      Object.assign(strategy, { waste_id: waste.waste_id, valve_settle_ms: 1200, before_dispense_wait_ms: 0,
        aspirate: { delta_steps: 162000, speed_raw: 360 }, syringe_dispense: { delta_steps: -162000, speed_raw: 360 } });
    }
  }
  for (const name of ["pre_clean", "post_clean", "standalone_clean"]) {
    Object.assign(snapshot.actions[name], { intake_us: 499, dispense_us: 1501 });
    Object.assign(config.actions[name], { intake_duty_u16: 1635, dispense_duty_u16: 4918 });
  }
  delete snapshot.actions.transfer_valve;
  snapshot.content_hash = createHash("sha256").update(canonicalJson(snapshot)).digest("hex");
  return { snapshot, config, evidence_id: randomUUID(), layout: { ...snapshot.layout, fixed_source_bindings: snapshot.bindings },
    catalog: { schema_version: 1, drugs: [], batches: [], sources: snapshot.sources },
    remaining_nl: Object.fromEntries(snapshot.sources.map(source => [source.source_id,
      source.source_id === snapshot.bindings.syringe_clean ? waterNl : "0"])) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [instance, evidencePath, waterNl, destination] = process.argv.slice(2);
  if (!instance || !evidencePath || !/^[1-9][0-9]*$/.test(waterNl ?? "") || !destination) {
    throw Error("用法 node scripts/m3-field-clean-manifest.mjs <Windows 设备实例 ID> <验收证据文件> <清水库存 nL> <清单路径>");
  }
  const evidence = createHash("sha256").update(await readFile(evidencePath)).digest("hex");
  await writeFile(destination, JSON.stringify(cleanManifest(instance, evidence, waterNl), null, 2), { flag: "wx" });
}
