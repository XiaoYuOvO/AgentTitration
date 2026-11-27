import { createHash, randomUUID } from "node:crypto";
import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Sha256 } from "../../../../contracts/src/common.js";
import { DeviceResource, ProtocolVersion, MAX_MOTOR_SPEED } from "../../../../contracts/src/device.js";
import type { ServiceConfig } from "../../../../contracts/src/service-config.js";
import { DeviceMode } from "../../../../contracts/src/simulation.js";
import { ResourceConfigurationSchema, type SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { validateSimulationSnapshot } from "../../domain/simulation-snapshot-validation.js";
import { PublicationStatus } from "../../ports/platform.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { isPublicationFileMissing, readPublicationFile } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

export const fieldProfileAxes = [DeviceResource.X, DeviceResource.Y, DeviceResource.Z, DeviceResource.Syringe] as const;
const editable = ["min_position", "max_position", "max_delta", "min_speed", "max_speed", "speed_raw"] as const;
type FieldSnapshot = Extract<SimulationSnapshot, { device_mode: DeviceMode.PicoField }>;
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const equals = (a: object, b: object) => canonicalJson(a) === canonicalJson(b);
export class FieldProfileError extends Error {}

export function configuredFieldSnapshot(base: FieldSnapshot, settings: ServiceConfig): FieldSnapshot {
  const config = settings.devices;
  if (!config.hardware_verified) throw new FieldProfileError("现场设备配置缺少验收依据。");
  const resource_profiles = config.resources;
  for (const key of Object.keys(base.resource_profiles) as (keyof typeof resource_profiles)[]) {
    const previous = base.resource_profiles[key], candidate = resource_profiles[key];
    const permitted = { ...previous, max_speed: candidate.max_speed === previous.max_speed
      ? previous.max_speed : Math.min(previous.max_speed, MAX_MOTOR_SPEED) };
    if (fieldProfileAxes.some(axis => axis === key)) for (const field of editable) permitted[field] = candidate[field];
    if (!equals(candidate, permitted)) throw new FieldProfileError(`现场配置 ${key} 包含不能从 service.json 更新的字段。`);
  }
  const profile_version = config.profile_version ?? base.profile_version;
  function cleanSpeeds<T extends FieldSnapshot["actions"]["post_clean"]>(clean: T, speeds: ServiceConfig["actions"]["post_clean"]) {
    return { ...clean, aspirate: { ...clean.aspirate, speed_raw: speeds.aspirate.speed_raw },
      syringe_dispense: { ...clean.syringe_dispense, speed_raw: speeds.syringe_dispense.speed_raw } };
  }
  const actions = { ...base.actions, pre_clean: cleanSpeeds(base.actions.pre_clean, settings.actions.pre_clean),
    post_clean: cleanSpeeds(base.actions.post_clean, settings.actions.post_clean),
    standalone_clean: cleanSpeeds(base.actions.standalone_clean, settings.actions.standalone_clean) };
  if (profile_version === base.profile_version && equals(resource_profiles, base.resource_profiles) && equals(actions, base.actions)) return base;
  const { content_hash, ...initial } = base;
  const content = { ...initial, profile_version, resource_profiles, actions, calibration_base_hash: base.calibration_base_hash ?? content_hash };
  return { ...content, content_hash: hash(content) };
}

export function verifyFieldProfile(snapshot: FieldSnapshot) {
  const issue = validateSimulationSnapshot(snapshot)[0];
  if (issue) throw new FieldProfileError(`现场配置 ${issue.path} ${issue.message}`);
  for (const axis of [DeviceResource.X, DeviceResource.Y] as const) {
    const { min_position, max_position } = snapshot.resource_profiles[axis];
    if (min_position > 0 || max_position < 0) throw new FieldProfileError(`${axis} 行程须包含归零点 0。`);
  }
  const limit = snapshot.z_geometry?.lateral_max_steps;
  if (limit !== undefined && limit > snapshot.resource_profiles.Z.max_position) throw new FieldProfileError("已发布的 Z 横移高度超出新行程。");
}

const axesSchema = Type.Object(Object.fromEntries(fieldProfileAxes.map(axis => [axis, ResourceConfigurationSchema])), { additionalProperties: false });
const activationSchema = Type.Object({ revision: PositiveInteger, initial_hash: Sha256, profile_hash: Sha256,
  execution_hash: Sha256, profile_version: ProtocolVersion, axes: axesSchema, activated_at: Type.String({ format: "date-time" }) }, { additionalProperties: false });
type Activation = Static<typeof activationSchema>;
const validate = createValidator(activationSchema);

export class RuntimeFieldProfile {
  constructor(private readonly files: RuntimeWritableFileSession, private readonly initial: FieldSnapshot) {}

  private path(revision: number) { return `config/field-profile-${this.initial.content_hash}-${revision}.json`; }

  private async read(revision: number): Promise<Activation | null> {
    let bytes: Uint8Array;
    try { bytes = await readPublicationFile(this.files, this.path(revision)); }
    catch (cause) { if (isPublicationFileMissing(cause)) return null; throw cause; }
    const result = validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    if (!result.valid || result.value.revision !== revision || result.value.initial_hash !== this.initial.content_hash)
      throw new FieldProfileError("现场配置启用记录无效。");
    return result.value;
  }

  async pending(candidate: FieldSnapshot) {
    let previous: Activation | null = null, lowerRevision = 0;
    let lower = this.initial.resource_profiles.SYRINGE.min_position;
    for (let revision = 1; ; revision++) {
      const current = await this.read(revision);
      if (current === null) break;
      const nextLower = current.axes.SYRINGE!.min_position;
      if (nextLower !== lower) { lowerRevision = revision; lower = nextLower; }
      previous = current;
    }
    const next = (previous?.revision ?? 0) + 1;
    if (candidate.resource_profiles.SYRINGE.min_position !== lower) lowerRevision = next;
    const revision = candidate.content_hash === (previous?.profile_hash ?? this.initial.content_hash) ? null : next;
    return { revision, lowerRevision };
  }

  async activate(revision: number, candidate: FieldSnapshot, execution: FieldSnapshot) {
    const axes = Object.fromEntries(fieldProfileAxes.map(axis => [axis, candidate.resource_profiles[axis]]));
    const record = { revision, initial_hash: this.initial.content_hash, profile_hash: candidate.content_hash,
      execution_hash: execution.content_hash, profile_version: candidate.profile_version, axes, activated_at: new Date().toISOString() };
    const prepared = await new AtomicFilePublisher(this.files).prepare(`config/.field-profile-${randomUUID()}.json`, Buffer.from(canonicalJson(record)));
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new FieldProfileError("无法写入现场配置启用记录。");
    const { byte_length, sha256 } = prepared.reference;
    const result = await this.files.publishCreateOnly({ source_path: prepared.reference.path, target_path: this.path(revision), expected_source: { byte_length, sha256 } });
    const saved = result.status === PublicationStatus.Published ? await this.read(revision) : null;
    if (saved === null || !equals(record, saved)) throw new FieldProfileError("现场配置启用记录待核对。");
  }
}
