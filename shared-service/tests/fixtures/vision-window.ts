import { createHash, randomUUID } from "node:crypto";
import { WriteStatus } from "../../../contracts/src/journal.js";
import type { SavedVisionReady } from "../../../contracts/src/vision-ready-observation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { VisionWindowRecordSchema } from "../../../contracts/src/vision-window-commit.js";
import type { VisionWindowCommit, VisionWindowIdentity } from "../../../contracts/src/vision-window-commit.js";
import { canonicalJson } from "../../src/infrastructure/persistence/canonical-json.js";
import { validateSimulationFact } from "../../src/infrastructure/persistence/business-commit-state.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import { createTitrationVisionInput, visionBindingId, visionServiceId } from "./titration-vision.js";
import { createVisionObservationSession, restoreVisionObservationJournal } from "./vision-ready-observation.js";
import type { VisionObservationJournal, VisionObservationSeed } from "./vision-ready-observation.js";

export function visionWindowIdentity(): VisionWindowIdentity {
  return { commit_id: randomUUID(), operation_id: randomUUID(), dose_epoch: randomUUID(), now_ms: 30000 };
}
export async function pureVisionWindowFixture(completed_intake = false) {
  const input = await createTitrationVisionInput(completed_intake);
  const observation = createVisionObservationSession({ current: () => input, service_instance_id: visionServiceId });
  try {
    const ready = await observation.session.prepare(observation.request);
    const saved: SavedVisionReady = { ready, receipt: { event_id: randomUUID(), record_seq: 1,
      record_hash: "1".repeat(64), segment_id: randomUUID(), storage_epoch: 1 } };
    return { input, saved, identity: visionWindowIdentity() };
  } finally { observation.session.release(visionBindingId); }
}
export async function recordVisionWindowReady(env: VisionObservationJournal, binding_id = visionBindingId) {
  const observation = createVisionObservationSession(env, binding_id);
  const ready = await observation.session.prepare(observation.request);
  const result = await env.writer.recordVisionReady(observation.session, binding_id);
  if (result.status !== WriteStatus.Durable) throw new Error("Durable vision readiness required.");
  const saved = env.writer.readVisionReady(binding_id);
  if (!saved) throw new Error("Published vision readiness required.");
  return { ...observation, ready, saved, identity: visionWindowIdentity() };
}
export async function restoreVisionWindowFixture(seed: VisionObservationSeed) {
  const env = await restoreVisionObservationJournal(seed);
  return { ...env, ...await recordVisionWindowReady(env) };
}
export function visionWindowRecord(env: VisionObservationJournal, draft: VisionWindowCommit) {
  const boundary = env.writer.status().last_durable_boundary;
  if (!boundary) throw new Error("Durable vision prefix required.");
  const { event_type, correlation, payload, ...fields } = draft;
  const encoded = env.codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, {
    record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash, event_id: randomUUID(),
    recorded_at: new Date().toISOString(), service_instance_id: env.service_instance_id, segment_id: env.segment,
  });
  const checked = createValidator(VisionWindowRecordSchema)(encoded.record);
  if (!checked.valid) throw new Error("Strict vision window record required.");
  return checked.value;
}
export function rehashVisionWindowRecord(record: object): Buffer {
  const unsigned = Object.fromEntries(Object.entries(record).filter(([key]) => key !== "record_hash"));
  Reflect.set(record, "record_hash", createHash("sha256").update(canonicalJson(unsigned)).digest("hex"));
  return Buffer.from(`${canonicalJson(record)}\n`);
}
export function visionWindowBlockingFact(env: VisionObservationJournal, seed: VisionObservationSeed) {
  let previous = { record_seq: 0, record_hash: GENESIS_HASH };
  for (const line of seed.bytes.toString("utf8").trimEnd().split("\n")) {
    const record = env.codec.verifyLine(Buffer.from(`${line}\n`), previous);
    previous = record;
    const fact = validateSimulationFact({ event_type: record.event_type, correlation: record.correlation, payload: record.payload });
    if (fact.valid) return fact.value;
  }
  throw new Error("A real Worker fact is required to hold the writer queue.");
}
