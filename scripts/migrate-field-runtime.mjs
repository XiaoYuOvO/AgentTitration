import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { snapshotSourceBindings } from "../dist/contracts/src/layout.js";
import { PublicationReadStatus } from "../dist/shared-service/src/infrastructure/persistence/publication-types.js";
import { PublishedJournalReader } from "../dist/shared-service/src/infrastructure/persistence/published-journal-reader.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";
import { withStoppedRuntime } from "../dist/shared-service/src/infrastructure/runtime/offline-timeline.js";
import { loadRuntimeConfiguration } from "../dist/shared-service/src/infrastructure/runtime/runtime-configuration.js";
import { publishedLabCatalog } from "../dist/shared-service/src/infrastructure/runtime/runtime-lab-catalog.js";
import { configuredFieldSnapshot, verifyFieldProfile } from "../dist/shared-service/src/infrastructure/runtime/runtime-field-profile.js";
import { fixtureSnapshot, RuntimeCalibrationRecords, withSyringeSpeedSettings } from "../dist/shared-service/src/infrastructure/runtime/runtime-calibration-records.js";
import { readFieldBundle } from "../dist/shared-service/src/infrastructure/runtime/field-manifest.js";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { RuntimeInitializationStatus } from "../dist/contracts/src/runtime-initialization.js";

async function manifestFromRuntime(files, instanceId) {
  const { config, snapshot: initial, catalog: baseline } = await loadRuntimeConfiguration(files);
  const reader = new PublishedJournalReader(files, 1);
  const log = await reader.read();
  if (log.status !== PublicationReadStatus.VerifiedPrefix) throw new Error(log.error?.message ?? "源日志尾部待恢复。");
  const device = reader.readDevice(initial.device_id)?.value;
  if (!initial.hardware_verified || !device || device.mock || device.device_id !== initial.device_id ||
      initial.instance_id !== config.serial.device_instance_id || initial.device_id !== config.data.simulation_device_id) {
    throw new Error("源运行目录的设备绑定与现场快照不符。");
  }
  if (device.unresolved_effects.length || reader.recoverySource().hasUnsettledDeviceWork()) {
    throw new Error("源目录仍有未完成任务、库存预留或未决影响，请先完成处置。");
  }
  if (baseline.layout.record.layout_id !== initial.layout.layout_id) throw new Error("现场布局与执行布局不一致。");
  const current = publishedLabCatalog(baseline, reader.readLabCatalog(), id => reader.readInventory(id));
  const layout = current.layout.record;
  const catalog = { schema_version: 1, drugs: current.drugs.rows, batches: current.batches.rows, sources: current.sources.rows };
  const profile = withSyringeSpeedSettings(configuredFieldSnapshot(initial, config), config.calibration.SYRINGE);
  const base = fixtureSnapshot(profile, layout, catalog.sources);
  const records = await RuntimeCalibrationRecords.load(files, base, initial.device_id, initial.device_mode);
  verifyFieldProfile(records.snapshot);

  const { content_hash, calibration_base_hash, ...content } = base;
  const { fixed_source_bindings, ...geometry } = layout;
  Object.assign(content, { instance_id: instanceId, layout: geometry, bindings: snapshotSourceBindings(fixed_source_bindings), sources: catalog.sources });
  const snapshot = { ...content, content_hash: createHash("sha256").update(canonicalJson(content)).digest("hex") };
  const remaining_nl = Object.fromEntries(current.inventory.rows.map(({ source_id, remaining }) =>
    [source_id, remaining?.denominator === "1" ? remaining.numerator : remaining]));
  const settings = structuredClone(config);
  settings.serial.device_instance_id = instanceId;
  return { config: settings, layout, catalog, snapshot, evidence_id: randomUUID(), remaining_nl,
    calibration_records: { axes: records.axes, geometry: records.geometry } };
}

async function main() {
  const [sourcePath, destinationPath] = process.argv.slice(2);
  if (!sourcePath || !destinationPath) throw new Error("用法：node scripts/migrate-field-runtime.mjs <源运行目录> <新交接目录>");
  const source = await realpath(sourcePath);
  const destination = join(await realpath(dirname(resolve(destinationPath))), basename(resolve(destinationPath)));
  const rel = relative(source, destination);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) throw new Error("交接目录须位于源运行目录之外。");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let id;
  try { id = (await prompt.question("请输入同一套 Pico 在新电脑上的 Windows USB 实例 ID：")).trim(); }
  finally { prompt.close(); }
  if (!/^USB\\[^\\\x00-\x1f]+\\[^\\\x00-\x1f]+$/i.test(id)) throw new Error("请输入完整的 Windows USB 实例 ID。");
  const manifest = await withStoppedRuntime(source, files => manifestFromRuntime(files, id));
  await mkdir(destination);
  const path = join(destination, "field-manifest.json"), runtime = join(destination, "run");
  await writeFile(path, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
  await readFieldBundle(path);
  const { result } = await initializeRuntime(runtime, undefined, path);
  if (result.status !== RuntimeInitializationStatus.Initialized) throw new Error("新运行目录初始化失败：" + result.code);
  console.log("已生成", path, "\n已初始化", runtime, "\n库存来源数", manifest.catalog.sources.length);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
