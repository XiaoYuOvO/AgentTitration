import { FieldCalibrationRecordsSchema } from "../../../../contracts/src/field-manifest.js";
import { Type, type Static } from "@sinclair/typebox";
import { createHash, randomUUID } from "node:crypto";
import { CalibrationAxis, fitCalibration } from "../../../../contracts/src/calibration-fit.js";
import { CalibrationAxesSchema, type CalibrationSettings, type CalibrationSave, type WorkbenchCalibrationView } from "../../../../contracts/src/workbench-calibration.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { snapshotSourceBindings, type Layout } from "../../../../contracts/src/layout.js";
import type { SourceContainer } from "../../../../contracts/src/sources.js";
import { defaultXyMmPerStep } from "../../../../contracts/src/layout-fixtures.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import type { DeviceMode } from "../../../../contracts/src/simulation.js";
import { PublicationStatus } from "../../ports/platform.js";
import { deriveLayoutPositions } from "../../domain/runtime-data-references.js";
import { positiveDecimalRatio } from "../../domain/numeric-primitives.js";
import { unreachableWorkPosition } from "../../domain/hole-registration.js";
import { immutableCopy, sameValue } from "../../domain/collections.js";
import { validateSimulationSnapshot } from "../../domain/simulation-snapshot-validation.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { readPublicationFile, isPublicationFileMissing } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

type Axes = WorkbenchCalibrationView["axes"];
const nominal = { ...defaultXyMmPerStep, [CalibrationAxis.Z]: 1 / 6400 };

type Records = Static<typeof FieldCalibrationRecordsSchema>;
const validate = createValidator(Type.Union([CalibrationAxesSchema, FieldCalibrationRecordsSchema]));
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const calibrationSnapshotRefs = (snapshot: SimulationSnapshot) => ({
  config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations),
});
export function withCleaningWaterRoute(base: SimulationSnapshot): SimulationSnapshot {
  if (base.actions.water_uses_cleaning && base.actions.water_pre_clean_in_action) return base;
  const { content_hash, ...original } = base;
  const content = { ...original, actions: { ...base.actions, water_uses_cleaning: true as const, water_pre_clean_in_action: true as const },
    calibration_base_hash: original.calibration_base_hash ?? content_hash };
  return immutableCopy({ ...content, content_hash: hash(content) });
}
export function withSyringeSpeedSettings<T extends SimulationSnapshot>(base: T, settings: SimulationSnapshot["calibrations"]["SYRINGE"]): T {
  const current = base.calibrations.SYRINGE;
  const syringe = { ...current, ...(settings.motor && { motor: settings.motor }),
    ...(settings.steps_per_sec_per_raw && { steps_per_sec_per_raw: settings.steps_per_sec_per_raw }) };
  if (sameValue(syringe, current)) return base;
  const { content_hash, ...original } = base;
  const content = { ...original, calibrations: { ...base.calibrations, SYRINGE: syringe }, calibration_base_hash: base.calibration_base_hash ?? content_hash };
  return { ...base, ...content, content_hash: hash(content) };
}

export function fixtureSnapshot(base: SimulationSnapshot, layout: Layout, sources: SourceContainer[]): SimulationSnapshot {
  if (base.layout.layout_id.toLowerCase() !== layout.layout_id.toLowerCase()) return base;
  if (layout.version === base.layout.version && sameValue(base.sources, sources)) return base;
  const { pre_clean, post_clean, standalone_clean } = base.actions;
  const { fixed_source_bindings: fixed, ...geometry } = deriveLayoutPositions(layout, [pre_clean.waste_id, post_clean.waste_id, standalone_clean.waste_id]);
  const bindings = snapshotSourceBindings(fixed);
  const { content_hash, ...original } = base;
  const content = { ...original, layout: geometry, sources, bindings, calibration_base_hash: original.calibration_base_hash ?? content_hash };
  return immutableCopy({ ...content, content_hash: hash(content) });
}

function initial(snapshot: SimulationSnapshot): Axes {
  const empty = (coefficient: number) => ({ saved_revision: 0, published_revision: 0, pairs: [], published_pairs: [], coefficient });
  const syringe = snapshot.calibrations.SYRINGE;
  const xy = snapshot.xy_mm_per_step ?? defaultXyMmPerStep;
  return { X: empty(xy.X), Y: empty(xy.Y), Z: empty(snapshot.z_mm_per_step ?? nominal.Z),
    SYRINGE: empty(Number(syringe.reference_nl) / Number(syringe.reference_steps) / 1e6) };
}
function calibratedSnapshot(base: SimulationSnapshot, axes: Axes, geometry: Records["geometry"]): SimulationSnapshot {
  const revisions = Object.values(axes).reduce((total, axis) => total + axis.published_revision, 0);
  if (!revisions && !geometry.revision) return base;
  const profiles = { ...base.resource_profiles }, calibrations = { ...base.calibrations }, actions = { ...base.actions };
  for (const axis of [CalibrationAxis.X, CalibrationAxis.Y, CalibrationAxis.Z] as const) {
    const record = axes[axis];
    if (!record.published_revision) continue;
    const profile = profiles[axis], physical = nominal[axis] * Number(profile.logic_to_steps.numerator) / Number(profile.logic_to_steps.denominator);
    profiles[axis] = { ...profile, logic_to_steps: positiveDecimalRatio(physical / record.coefficient!) };
  }
  if (axes.SYRINGE.published_revision) {
    const { numerator, denominator } = positiveDecimalRatio(axes.SYRINGE.coefficient! * 1e6);
    const travel = profiles.SYRINGE.max_position - (base.hardware_verified ? profiles.SYRINGE.min_position : 0);
    const usable = BigInt(travel) * BigInt(numerator) / BigInt(denominator);
    if (usable < BigInt(actions.syringe_capacity_nl)) {
      actions.syringe_capacity_nl = usable.toString();
      const fullSteps = Number(usable * BigInt(denominator) / BigInt(numerator));
      for (const key of ["pre_clean", "post_clean", "standalone_clean"] as const) {
        const clean = actions[key];
        if (clean.aspirate.delta_steps === travel && clean.aspirate.delta_steps > fullSteps)
          Object.assign(actions, { [key]: { ...clean, aspirate: { ...clean.aspirate, delta_steps: fullSteps },
            syringe_dispense: { ...clean.syringe_dispense, delta_steps: -fullSteps } } });
      }
    }
    calibrations.SYRINGE = { ...calibrations.SYRINGE, version: base.calibrations.SYRINGE.version + axes.SYRINGE.published_revision,
      reference_nl: numerator, reference_steps: denominator };
  }
  const { content_hash: baseHash, ...content } = base;
  const { revision: geometryRevision, ...z_geometry } = geometry;
  const modified = { ...content, config_version: base.config_version + revisions + geometry.revision, calibrations, resource_profiles: profiles, actions,
    ...((axes.X.published_revision || axes.Y.published_revision) && { xy_mm_per_step: { X: axes.X.coefficient!, Y: axes.Y.coefficient! } }),
    calibration_base_hash: base.calibration_base_hash ?? baseHash,
    ...(geometryRevision && { z_geometry }),
    ...((geometry.revision || base.z_geometry) && { z_mm_per_step: axes.Z.published_revision ? axes.Z.coefficient! : base.z_mm_per_step ?? nominal.Z }) };
  const result = { ...modified, content_hash: hash(modified) };
  const issues = validateSimulationSnapshot(result);
  if (issues.length) throw new RangeError(issues[0]!.message);
  return immutableCopy(result);
}
export function validateCalibrationRecord(record: Records) {
  for (const axis of Object.values(CalibrationAxis)) {
    const r = record.axes[axis];
    if (r.published_revision > r.saved_revision || Boolean(r.saved_revision) !== Boolean(r.pairs.length)
      || Boolean(r.published_revision) !== Boolean(r.published_pairs.length)) throw new Error("设备校准版本不符。");
    if (r.pairs.length) fitCalibration(axis,r.pairs);
    if (r.published_pairs.length && fitCalibration(axis,r.published_pairs).coefficient !== r.coefficient)
      throw new Error("设备校准系数与校验对不符。");
  }
}
export function calibrationRecordPrefix(deviceId: string, mode: DeviceMode, base: SimulationSnapshot) {
  return "config/calibration-" + mode + "-" + deviceId + "-" + (base.calibration_base_hash ?? base.content_hash) + "-";
}
export class RuntimeCalibrationRecords {
  readonly holePreviewHash = hash;
  private readonly prefix: string;
  private revision = 0;
  private uncertain = false;
  get usable(): boolean { return !this.uncertain; }
  axes: Axes;
  geometry: Records["geometry"];
  snapshot: SimulationSnapshot;
  private constructor(private readonly files: RuntimeWritableFileSession, private readonly base: SimulationSnapshot, deviceId: string, mode: DeviceMode) {
    this.prefix = calibrationRecordPrefix(deviceId, mode, base);
    this.axes = initial(base);
    this.geometry = { revision: 0, bottom_tip_mm: null, lateral_max_steps: 0, ...base.z_geometry };
    this.snapshot = base;
  }
  static async load(files: RuntimeWritableFileSession, base: SimulationSnapshot, deviceId: string, mode: DeviceMode) {
    const records = new RuntimeCalibrationRecords(files, base, deviceId, mode);
    for (let version = 1; ; version++) {
      const found = await records.read(version);
      if (!found) break;
      records.axes = found.axes;
      records.geometry = found.geometry;
      records.revision = version;
    }
    records.snapshot = calibratedSnapshot(base, records.axes, records.geometry);
    return records;
  }
  private async read(version: number) {
    let bytes: Uint8Array;
    try { bytes = await readPublicationFile(this.files, this.prefix + version + ".json"); }
    catch (cause) { if (isPublicationFileMissing(cause)) return null; throw cause; }
    const parsed = validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    if (!parsed.valid) throw new Error("设备校准记录格式无效。");
    const record = "axes" in parsed.value ? parsed.value : { axes: parsed.value, geometry: this.geometry };
    validateCalibrationRecord(record);
    return record;
  }
  async save({axis, pairs}: CalibrationSave) {
    const previous = this.axes[axis];
    fitCalibration(axis,pairs);
    await this.store({ ...this.axes, [axis]: { ...previous, pairs, saved_revision: previous.saved_revision + 1 } }, this.snapshot, this.geometry);
  }
  async publish(axis: CalibrationAxis, layout: Layout, sources: readonly SourceContainer[]) {
    const record = this.axes[axis];
    const axes = { ...this.axes, [axis]: { ...record, published_revision: record.saved_revision, published_pairs: record.pairs,
      coefficient: fitCalibration(axis, record.pairs).coefficient } };
    const current = fixtureSnapshot(this.base, layout, [...sources]);
    const snapshot = calibratedSnapshot(current, axes, this.geometry);
    if (axis === CalibrationAxis.X || axis === CalibrationAxis.Y) {
      const label = unreachableWorkPosition(layout, sources, snapshot);
      if (label) throw new RangeError(label + " 的目标超出生效行程。");
    }
    await this.store(axes, snapshot, this.geometry);
  }
  async settings(input: CalibrationSettings, layout: Layout, sources: readonly SourceContainer[]) {
    const { lateral_max_steps, bottom_tip_mm } = input;
    const bottom = this.snapshot.resource_profiles.Z.max_position;
    if (lateral_max_steps > bottom) throw new RangeError("横移高度超出 Z 行程。");
    if (input.confirmed_bottom_steps !== undefined && input.confirmed_bottom_steps !== bottom)
      throw new RangeError("Z 工作下端已改变，请刷新校准页并重新测量。");
    const stale = this.snapshot.hardware_verified && this.geometry.bottom_tip_mm !== null && this.geometry.bottom_reference_steps !== bottom;
    if (stale && bottom_tip_mm !== null && bottom_tip_mm !== this.geometry.bottom_tip_mm && input.confirmed_bottom_steps === undefined)
      throw new RangeError("请在当前 Z 工作下端实测针尖高度并确认下端脉冲。");
    const reference = stale && input.confirmed_bottom_steps === undefined ? this.geometry.bottom_reference_steps : bottom;
    const geometry = { revision: this.geometry.revision + 1, bottom_tip_mm, lateral_max_steps,
      ...(bottom_tip_mm !== null && reference !== undefined && { bottom_reference_steps: reference }) };
    const current = fixtureSnapshot(this.base, layout, [...sources]);
    await this.store(this.axes, calibratedSnapshot(current, this.axes, geometry), geometry);
  }
  private async store(axes: Axes, snapshot: SimulationSnapshot, geometry: Records["geometry"]) {
    if (this.uncertain) throw new Error("校准文件发布结果待重启核对。");
    const candidate = "config/.calibration-" + randomUUID() + ".json", next = this.revision + 1;
    const prepared = await new AtomicFilePublisher(this.files).prepare(candidate, Buffer.from(JSON.stringify({ axes, geometry })));
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("无法写入校准文件。");
    const { byte_length, sha256 } = prepared.reference;
    this.uncertain = true;
    const published = await this.files.publishCreateOnly({ source_path: candidate, target_path: this.prefix + next + ".json", expected_source: { byte_length, sha256 } });
    if (published.status !== PublicationStatus.Published || canonicalJson(await this.read(next)) !== canonicalJson({ axes, geometry }))
      throw new Error("校准文件发布待核对。");
    this.revision = next;
    this.axes = axes;
    this.geometry = geometry;
    this.snapshot = snapshot;
    this.uncertain = false;
  }
}
