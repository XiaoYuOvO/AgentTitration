import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { validateSimulationSnapshotInput } from "../dist/shared-service/src/infrastructure/simulation/snapshot-validation.js";
import { createSimulationSnapshot, SimulationSnapshotVariant } from "../dist/shared-service/src/infrastructure/simulation/snapshot-fixture.js";
import { initializeRuntime } from "../dist/shared-service/src/infrastructure/runtime/initialize-runtime.js";
import { canonicalJson } from "../dist/shared-service/src/infrastructure/persistence/canonical-json.js";
import { ffmpegRawFrames, encodeBgr24ToJpeg } from "../dist/shared-service/src/infrastructure/platform/ffmpeg-camera.js";
import { createSharedCameraBuffer } from "../dist/shared-service/src/infrastructure/platform/win32-shared-camera.js";

export const saveJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + "\n");
export async function fileIdentity(path) {
  const hash = createHash("sha256");
  let size_bytes = 0;
  for await (const bytes of createReadStream(path)) { hash.update(bytes); size_bytes += bytes.length; }
  return { path, size_bytes, sha256: hash.digest("hex") };
}

export async function loadReplayMedia(video, metadata, executable) {
  const probe = await promisify(execFile)("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height,r_frame_rate,duration", "-of", "json", video], { windowsHide: true });
  const [stream] = JSON.parse(probe.stdout).streams;
  const [a, b] = stream.r_frame_rate.split("/").map(Number);
  const format = { width: stream.width, height: stream.height, fps: a / b };
  assert(Number.isInteger(format.fps) && format.fps > 0);
  assert(metadata.toLowerCase().endsWith(".json"));
  const onnx = metadata.slice(0, -5) + ".onnx";
  const [recording, description, network, program] = await Promise.all([video, metadata, onnx, executable].map(fileIdentity));
  const model = JSON.parse(await readFile(metadata, "utf8"));
  const key = "acceptance-" + recording.sha256;
  const camera = {
    async list() { return [{ key, name: basename(video) }]; },
    async openRaw(selected, signal) {
      assert.equal(selected, key);
      return { format, frames: ffmpegRawFrames("ffmpeg", ["-re", "-i", video], format, signal), shared: createSharedCameraBuffer(format) };
    },
    encodeJpeg: (bytes, size, signal) => encodeBgr24ToJpeg("ffmpeg", bytes, size, signal),
  };
  return { camera, model, inputs: { recording, description, network, program, stream: { ...format, duration_s: Number(stream.duration) } } };
}

export function configureReplay(config, instance, metadata, executable, scenario) {
  config.serial.device_instance_id = instance;
  config.actions.attached_clean_route = "syringe_only";
  config.vision = { launch_in_mock: true, executable, working_directory: dirname(executable),
    model_directory: dirname(metadata), args: ["--shared-service", "--auto-start"] };
  const { content_hash: previousHash, ...snapshot } = structuredClone(createSimulationSnapshot(SimulationSnapshotVariant.LargeTarget));
  snapshot.layout.targets[0].capacity_ml = 25;
  snapshot.actions.attached_clean_route = config.actions.attached_clean_route;
  snapshot.calibrations.SYRINGE.steps_per_sec_per_raw = { numerator: "1", denominator: "1" };
  if (scenario !== "complete") snapshot.resource_profiles.SYRINGE.operation_timeout_ms = 2500;
  return { previousHash, snapshot };
}

export function hashReplaySnapshot(snapshot) {
  const hashed = { ...snapshot, content_hash: createHash("sha256").update(canonicalJson(snapshot)).digest("hex") };
  const valid = validateSimulationSnapshotInput(hashed);
  assert(valid.valid, JSON.stringify(valid));
  return hashed;
}

export async function prepareReplay(instance, video, metadata, executable, scenario) {
  const media = await loadReplayMedia(video, metadata, executable);
  await mkdir("artifacts", { recursive: true });
  const dir = await mkdtemp(resolve("artifacts", "managed-vision-"));
  const runtime = join(dir, "runtime");
  const initialized = await initializeRuntime(runtime);
  assert.equal(initialized.result.status, "initialized", JSON.stringify(initialized));
  const configPath = join(runtime, "config/service.json");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const { previousHash, snapshot } = configureReplay(config, instance, metadata, executable, scenario);
  const hashed = hashReplaySnapshot(snapshot);
  const source = snapshot.sources.find(s => s.kind === "grid" && s.grid.x === 0 && s.grid.y === 0);
  const resources = { schema_version: 1, projects: [], models: [], batches: [{ schema_version: 1,
    batch_id: source.batch_id, version: 1, drug_id: randomUUID(), concentration: { value: 0.1, unit: "mol/L" } }] };
  await Promise.all([saveJson(configPath, config), saveJson(join(runtime, config.data.simulation_snapshot_path), hashed),
    saveJson(join(runtime, "data/vision-resources.json"), resources)]);
  const inputs = { ...media.inputs, instance, starting_snapshot_hash: previousHash, replay_snapshot_hash: hashed.content_hash,
    volume_basis: "simulated_nominal", source_id: source.source_id };
  await saveJson(join(dir, "inputs.json"), inputs);
  return { runtime, dir, inputs, model: media.model, camera: media.camera };
}

export function replayProject(camera_id, model_id) {
  return { schema_version: 1, name: "KMnO4_Na2SO3_4 录像验收", camera_id,
    notes: "实时录像回放。模拟板按反馈轮询完成运动，快慢流速等比例缩放。体积为模拟名义量。",
    recording: { save_video: true, save_images: true, image_interval_frames: 250,
      recorder: { codec: "libx264", preset: "veryfast", gop: 30, bitrate_kb: 2000 } },
    end_points: [{ name: "澄清终点", model_id, end_point_label_id: "transparent", end_point_threshold: 0.8, end_point_hold_seconds: 10,
      sample_name: "KMnO4", sample_volume_ml: 10, titrator_name: "Na2SO3", titrator_concentration_mol_l: 0.1, reaction_ratio: 2.5,
      speed_provider: { type: "critical", params: { fast_speed_ml_min: 0.09, slow_speed_ml_min: 0.06,
        critical_label_id: "kmno4_intermedia", critical_threshold: 0.7, step_time_seconds: 4 } } }] };
}
