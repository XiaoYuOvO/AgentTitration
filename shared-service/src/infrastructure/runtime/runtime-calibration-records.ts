import { createHash, randomUUID } from "node:crypto";
import { CalibrationAxis, fitCalibration } from "../../../../contracts/src/calibration-fit.js";
import { CalibrationAxesSchema, type CalibrationSave, type WorkbenchCalibrationView } from "../../../../contracts/src/workbench-calibration.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { SimulationSnapshot } from "../../../../contracts/src/simulation-snapshot.js";
import type { DeviceMode } from "../../../../contracts/src/simulation.js";
import { PublicationStatus } from "../../ports/platform.js";
import { immutableCopy } from "../../domain/collections.js";
import { validateSimulationSnapshot } from "../../domain/simulation-snapshot-validation.js";
import { canonicalJson } from "../persistence/canonical-json.js";
import { AtomicFilePublisher, CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { readPublicationFile, isPublicationFileMissing } from "../persistence/read-publication-file.js";
import type { RuntimeWritableFileSession } from "../platform/runtime-file-session.js";

type Axes = WorkbenchCalibrationView["axes"];
const nominal = { [CalibrationAxis.X]: 120 / 19533, [CalibrationAxis.Y]: 13.4 / 2000, [CalibrationAxis.Z]: 1 / 6400 };
const validate = createValidator(CalibrationAxesSchema);
const hash = (value: object) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export const calibrationSnapshotRefs = (snapshot: SimulationSnapshot) => ({
  config_hash: snapshot.content_hash, layout_hash: hash(snapshot.layout), calibration_hash: hash(snapshot.calibrations),
});
function initial(snapshot: SimulationSnapshot): Axes {
  const empty = (coefficient: number) => ({ saved_revision: 0, published_revision: 0, pairs: [], published_pairs: [], coefficient });
  const syringe = snapshot.calibrations.SYRINGE;
  return { X: empty(nominal.X), Y: empty(nominal.Y), Z: empty(nominal.Z),
    SYRINGE: empty(Number(syringe.reference_nl) / Number(syringe.reference_steps) / 1e6) };
}
function ratio(value: number) {
  const [digits, exponent] = value.toExponential().split("e") as [string,string];
  const scale = Number(exponent) - (digits.split(".")[1]?.length ?? 0);
  const coefficient = BigInt(digits.replace(".", ""));
  return { numerator: String(coefficient * 10n ** BigInt(Math.max(0, scale))), denominator: String(10n ** BigInt(Math.max(0, -scale))) };
}
function calibratedSnapshot(base: SimulationSnapshot, axes: Axes): SimulationSnapshot {
  const revisions = Object.values(axes).reduce((total, axis) => total + axis.published_revision, 0);
  if (!revisions) return base;
  const profiles = { ...base.resource_profiles }, calibrations = { ...base.calibrations }, actions = { ...base.actions };
  for (const axis of [CalibrationAxis.X, CalibrationAxis.Y, CalibrationAxis.Z] as const) {
    const record = axes[axis];
    if (!record.published_revision) continue;
    const profile = profiles[axis], physical = nominal[axis] * Number(profile.logic_to_steps.numerator) / Number(profile.logic_to_steps.denominator);
    profiles[axis] = { ...profile, logic_to_steps: ratio(physical / record.coefficient!) };
  }
  if (axes.SYRINGE.published_revision) {
    const { numerator, denominator } = ratio(axes.SYRINGE.coefficient! * 1e6);
    const usable = BigInt(profiles.SYRINGE.max_position) * BigInt(numerator) / BigInt(denominator);
    if (usable < BigInt(actions.syringe_capacity_nl)) {
      actions.syringe_capacity_nl = usable.toString();
      const fullSteps = Number(usable * BigInt(denominator) / BigInt(numerator));
      for (const key of ["pre_clean", "post_clean", "standalone_clean"] as const) {
        const clean = actions[key];
        if (clean.aspirate.delta_steps === profiles.SYRINGE.max_position && clean.aspirate.delta_steps > fullSteps)
          Object.assign(actions, { [key]: { ...clean, aspirate: { ...clean.aspirate, delta_steps: fullSteps },
            syringe_dispense: { ...clean.syringe_dispense, delta_steps: -fullSteps } } });
      }
    }
    calibrations.SYRINGE = { ...calibrations.SYRINGE, version: base.calibrations.SYRINGE.version + axes.SYRINGE.published_revision,
      reference_nl: numerator, reference_steps: denominator };
  }
  const { content_hash: baseHash, ...content } = base;
  const modified = { ...content, config_version: base.config_version + revisions, calibrations, resource_profiles: profiles, actions,
    calibration_base_hash: baseHash };
  const result = { ...modified, content_hash: hash(modified) };
  const issues = validateSimulationSnapshot(result);
  if (issues.length) throw new RangeError(issues[0]!.message);
  return immutableCopy(result);
}
export class RuntimeCalibrationRecords {
  private readonly prefix: string;
  private revision = 0;
  private uncertain = false;
  get usable(): boolean { return !this.uncertain; }
  axes: Axes;
  snapshot: SimulationSnapshot;
  private constructor(private readonly files: RuntimeWritableFileSession, private readonly base: SimulationSnapshot, deviceId: string, mode: DeviceMode) {
    this.prefix = "config/calibration-" + mode + "-" + deviceId + "-" + base.content_hash + "-";
    this.axes = initial(base);
    this.snapshot = base;
  }
  static async load(files: RuntimeWritableFileSession, base: SimulationSnapshot, deviceId: string, mode: DeviceMode) {
    const records = new RuntimeCalibrationRecords(files, base, deviceId, mode);
    for (let version = 1; ; version++) {
      const found = await records.read(version);
      if (!found) break;
      records.axes = found;
      records.revision = version;
    }
    records.snapshot = calibratedSnapshot(base, records.axes);
    return records;
  }
  private async read(version: number) {
    let bytes: Uint8Array;
    try { bytes = await readPublicationFile(this.files, this.prefix + version + ".json"); }
    catch (cause) { if (isPublicationFileMissing(cause)) return null; throw cause; }
    const parsed = validate(JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(bytes)));
    if (!parsed.valid) throw new Error("设备校准记录格式无效。");
    for (const axis of Object.values(CalibrationAxis)) {
      const r = parsed.value[axis];
      if (r.published_revision > r.saved_revision || Boolean(r.saved_revision) !== Boolean(r.pairs.length)
        || Boolean(r.published_revision) !== Boolean(r.published_pairs.length)) throw new Error("设备校准版本不符。");
      if (r.pairs.length) fitCalibration(axis,r.pairs);
      if (r.published_pairs.length && fitCalibration(axis,r.published_pairs).coefficient !== r.coefficient)
        throw new Error("设备校准系数与校验对不符。");
    }
    return parsed.value;
  }
  async save({axis, pairs}: CalibrationSave) {
    const previous = this.axes[axis];
    fitCalibration(axis,pairs);
    await this.store({ ...this.axes, [axis]: { ...previous, pairs, saved_revision: previous.saved_revision + 1 } }, this.snapshot);
  }
  async publish(axis: CalibrationAxis) {
    const record = this.axes[axis];
    const axes = { ...this.axes, [axis]: { ...record, published_revision: record.saved_revision, published_pairs: record.pairs,
      coefficient: fitCalibration(axis, record.pairs).coefficient } };
    await this.store(axes, calibratedSnapshot(this.base, axes));
  }
  private async store(axes: Axes, snapshot: SimulationSnapshot) {
    if (this.uncertain) throw new Error("校准文件发布结果待重启核对。");
    const candidate = "config/.calibration-" + randomUUID() + ".json", next = this.revision + 1;
    const prepared = await new AtomicFilePublisher(this.files).prepare(candidate, Buffer.from(JSON.stringify(axes)));
    if (prepared.status !== CandidatePreparationStatus.Prepared) throw new Error("无法写入校准文件。");
    const { byte_length, sha256 } = prepared.reference;
    this.uncertain = true;
    const published = await this.files.publishCreateOnly({ source_path: candidate, target_path: this.prefix + next + ".json", expected_source: { byte_length, sha256 } });
    if (published.status !== PublicationStatus.Published || canonicalJson(await this.read(next)) !== canonicalJson(axes))
      throw new Error("校准文件发布待核对。");
    this.revision = next;
    this.axes = axes;
    this.snapshot = snapshot;
    this.uncertain = false;
  }
}
