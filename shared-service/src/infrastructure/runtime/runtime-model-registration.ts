import { createHash, randomUUID } from "node:crypto";
import { Type, type Static } from "@sinclair/typebox";
import { SchemaVersion, Uuid } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { VisionModelSnapshotSchema, type VisionModelSnapshot } from "../../../../contracts/src/vision-project.js";
import { validateVisionResourceConfigurations } from "../../domain/vision-project-validation.js";
import { FileStatus, PublicationStatus } from "../../ports/platform.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";
import { scanVisionModelDirectory } from "./vision-model-directory.js";

const directory = "data/vision-model-ids";
const binding = Type.Object({ file: Type.String({ minLength: 1 }), model_id: Uuid }, { additionalProperties: false });
type Binding = Static<typeof binding>;
const validateBinding = createValidator(binding);
const validateMap = createValidator(Type.Object({ schema_version: SchemaVersion, bindings: Type.Array(binding) }, { additionalProperties: false }));
const validateModel = createValidator(VisionModelSnapshotSchema);
const pathOf = (name: string) => directory + "/" + createHash("sha256").update(name).digest("hex") + ".json";

async function readOptional(files: RuntimeRecoveryFiles, path: string): Promise<unknown> {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readPublicationFile(files, path))); }
  catch (error) { if (isPublicationFileMissing(error)) return undefined; throw error; }
}

async function readMapping(files: RuntimeRecoveryFiles, names: ReadonlySet<string>) {
  const raw = await readOptional(files, "data/vision-model-map.json");
  const mapping = new Map<string, string>();
  if (raw === undefined) return mapping;
  const checked = validateMap(raw);
  if (!checked.valid) throw new Error("视觉模型文件映射格式无效。");
  for (const row of checked.value.bindings) {
    const name = row.file.toLowerCase();
    if (!names.has(name) || mapping.has(name)) throw new Error("视觉模型映射文件缺失或重复。");
    mapping.set(name, row.model_id);
  }
  return mapping;
}

async function registered(files: RuntimeRecoveryFiles, name: string, expected?: string): Promise<string | undefined> {
  const raw = await readOptional(files, pathOf(name));
  if (raw === undefined) return undefined;
  const checked = validateBinding(raw);
  if (!checked.valid || checked.value.file !== name) throw new Error("视觉模型登记与文件名不符。");
  if (expected && checked.value.model_id.toLowerCase() !== expected.toLowerCase()) throw new Error("显式映射与视觉模型登记冲突。");
  return checked.value.model_id.toLowerCase();
}

async function register(files: RuntimeRecoveryFiles, pending: readonly Binding[]) {
  if (!pending.length) return;
  if ((await files.ensureDirectory(directory)).status !== FileStatus.Ok) throw new Error("无法准备视觉模型登记目录。");
  const publisher = new AtomicFilePublisher(files);
  for (const row of pending) {
    const candidate = directory + "/.candidate-" + randomUUID() + ".json";
    const prepared = await publisher.prepare(candidate, Buffer.from(JSON.stringify(row) + "\n"));
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("无法保存模型登记候选。");
    const { byte_length, sha256 } = prepared.reference;
    const published = await files.publishCreateOnly({ source_path: candidate, target_path: pathOf(row.file), expected_source: { byte_length, sha256 } });
    if (published.status !== PublicationStatus.Published || await registered(files, row.file) !== row.model_id) throw new Error("无法确认视觉模型登记。");
  }
}

export async function loadRegisteredVisionModels(files: RuntimeRecoveryFiles, path: string) {
  const discovered = await scanVisionModelDirectory(path);
  const mapping = await readMapping(files, new Set(discovered.keys()));
  const models: VisionModelSnapshot[] = [], pending: Binding[] = [], ids = new Set<string>();
  for (const [name, fields] of discovered) {
    const specified = mapping.get(name), saved = await registered(files, name, specified);
    const model_id = (saved ?? specified ?? randomUUID()).toLowerCase();
    if (ids.has(model_id)) throw new Error("多个视觉模型使用了同一 UUID。");
    ids.add(model_id);
    const model = validateModel({ ...fields, model_id });
    if (!model.valid) throw new Error("视觉模型快照无效。");
    models.push(model.value);
    if (!saved) pending.push({ file: name, model_id });
  }
  if (validateVisionResourceConfigurations({ schema_version: 1, models, projects: [], batches: [] }).length) throw new Error("视觉模型标签无效。");
  await register(files, pending);
  return models;
}
