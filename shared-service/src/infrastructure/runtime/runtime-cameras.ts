import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import { SchemaVersion } from "../../../../contracts/src/common.js";
import { CameraViewSchema } from "../../../../contracts/src/usb-camera.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ServiceCameras } from "../../application/service-cameras.js";
import type { CameraRecord } from "../../application/service-cameras.js";
import { PublicationStatus } from "../../ports/platform.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import { DirectShowCameraSource } from "../platform/ffmpeg-camera.js";
import type { CameraSource } from "../../ports/camera.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

const record = Type.Object({ ...Type.Omit(CameraViewSchema, ["state"]).properties, key: Type.String({ minLength: 1 }) },
  { additionalProperties: false });
const validate = createValidator(Type.Object({ schema_version: SchemaVersion, cameras: Type.Array(record) }, { additionalProperties: false }));
const path = (version: number) => `config/cameras-${version}.json`;

async function load(files: RuntimeWritableFileSession, version: number): Promise<readonly CameraRecord[] | undefined> {
  try {
    const checked = validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(await readPublicationFile(files, path(version)))));
    if (!checked.valid) throw new Error("摄像头登记格式无效。");
    const keys = new Set<string>(), ids = new Set<string>();
    for (const entry of checked.value.cameras) {
      if (entry.key !== entry.key.toLowerCase() || entry.camera_id !== entry.camera_id.toLowerCase() || keys.has(entry.key) || ids.has(entry.camera_id)) {
        throw new Error("摄像头登记身份重复或格式无效。");
      }
      keys.add(entry.key);
      ids.add(entry.camera_id);
    }
    return checked.value.cameras;
  } catch (error) {
    if (!isPublicationFileMissing(error)) throw error;
    return undefined;
  }
}

async function latest(files: RuntimeWritableFileSession) {
  let revision = 0, high = 1;
  let initial: readonly CameraRecord[] = [];
  for (let found = await load(files, high); found; found = await load(files, high)) {
    revision = high;
    initial = found;
    high *= 2;
  }
  while (high - revision > 1) {
    const middle = revision + Math.floor((high - revision) / 2);
    const found = await load(files, middle);
    if (found) { revision = middle; initial = found; } else high = middle;
  }
  return { revision, initial };
}

export async function startRuntimeCameras(files: RuntimeWritableFileSession, directory: string, executable?: string | null,
  injectedSource?: CameraSource) {
  const source = injectedSource ?? (executable ? new DirectShowCameraSource(resolve(directory, executable)) : undefined);
  if (!source) return undefined;
  const { revision, initial } = await latest(files);
  let version = revision, blocked = false;
  return new ServiceCameras(source, {
    initial,
    async save(cameras) {
      if (blocked) return false;
      const candidate = `config/.cameras-${randomUUID()}.json`;
      const prepared = await new AtomicFilePublisher(files).prepare(candidate, Buffer.from(JSON.stringify({ schema_version: 1, cameras }) + "\n"));
      if (prepared.status !== CandidatePreparationStatus.Prepared) return false;
      const { byte_length, sha256 } = prepared.reference;
      try {
        const published = await files.publishCreateOnly({ source_path: candidate, target_path: path(version + 1), expected_source: { byte_length, sha256 } });
        if (published.status !== PublicationStatus.Published) {
          blocked = published.status === PublicationStatus.Uncertain;
          return false;
        }
        const confirmed = await load(files, version + 1);
        if (JSON.stringify(confirmed) !== JSON.stringify(cameras)) throw new Error("摄像头登记回读不一致。");
        version++;
        return true;
      } catch {
        blocked = true;
        return false;
      }
    },
  }, randomUUID);
}
