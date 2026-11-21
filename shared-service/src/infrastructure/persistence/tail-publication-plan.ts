import { posix } from "node:path";
import { Uuid } from "../../../../contracts/src/common.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";
import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH, PublicationReadCode, PublicationReadFailure } from "./publication-types.js";
import type { PublicationGeneration, PublicationManifest } from "./publication-types.js";
import { publicationHash, publicationPath, readGeneration, readManifest } from "./publication-validation.js";
import { PUBLICATION_CHAIN_LIMITS, PUBLICATION_RECORD_DIRECTORY, encodePublicationRecord, publicationRecordPath, verifyPublicationDataPath } from "./publication-record.js";
import { PUBLICATION_CHAIN_READ_LIMITS } from "./read-publication-chain.js";
import { rejectTailQuarantine } from "./tail-isolation-types.js";
import type { PreparedTailQuarantine } from "./tail-isolation-types.js";
import { TailPublicationTargetsSchema } from "./tail-publication-types.js";
import type { TailPublicationPlan, TailPublicationTargets } from "./tail-publication-types.js";
import { completePublicationBoundary } from "./complete-publication-types.js";
import type { CompletePublicationSource } from "./complete-publication-types.js";

type PlanSource = Pick<PreparedTailQuarantine, "publication" | "provenance">;

const validate = createValidator(TailPublicationTargetsSchema), validateId = createValidator(Uuid);
const jsonLine = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`);
function targetsFor(source: PlanSource, input: unknown, extra_paths: readonly string[]): TailPublicationTargets {
  const checked = validate(input);
  if (!checked.valid) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  const value = checked.value, generation = source.publication.generation;
  const segmentIds = new Set([generation.active_segment.segment_id, ...generation.closed_segments.map(segment => segment.segment_id),
    ...generation.source_evidence.map(evidence => evidence.segment_id)].map(id => id.toLowerCase()));
  if (source.provenance.generation_ids.includes(value.generation_id.toLowerCase()) || segmentIds.has(value.active_segment_id.toLowerCase())) {
    rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  }
  let targets: TailPublicationTargets;
  try {
    targets = { generation_id: value.generation_id, active_segment_id: value.active_segment_id,
      generation_path: publicationPath(value.generation_path), active_segment_path: publicationPath(value.active_segment_path),
      publication_candidate_path: publicationPath(value.publication_candidate_path) };
    verifyPublicationDataPath(targets.generation_path); verifyPublicationDataPath(targets.active_segment_path);
  } catch { rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget); }
  const candidate = /^\.candidate-(.+)\.json$/u.exec(posix.basename(targets.publication_candidate_path));
  if (posix.dirname(targets.publication_candidate_path) !== PUBLICATION_RECORD_DIRECTORY || !validateId(candidate?.[1]).valid) {
    rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget, targets.publication_candidate_path);
  }
  const paths = new Set([PUBLICATION_MANIFEST_PATH, ...source.provenance.generation_paths, generation.baseline.path,
    ...generation.closed_segments.map(segment => segment.path), generation.active_segment.path,
    ...generation.source_evidence.flatMap(evidence => [evidence.source_path, evidence.tail_path]),
    ...extra_paths].map(path => publicationPath(path).toLowerCase()));
  for (const target of [targets.generation_path, targets.active_segment_path, targets.publication_candidate_path]) {
    const key = target.toLowerCase();
    if (paths.has(key)) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget, target);
    paths.add(key);
  }
  return targets;
}
export function createTailPublicationPlan(source: PreparedTailQuarantine, input: unknown): TailPublicationPlan {
  const provenance = source.provenance;
  if (provenance.tip.publication_seq >= PUBLICATION_CHAIN_LIMITS.max_records) {
    throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication record count exhausted.");
  }
  const targets = targetsFor(source, input, [source.evidence.tail_path, ...(source.replacement ? [source.replacement.path] : [])]);
  const original = source.publication.generation, evidence = source.evidence;
  const generation: PublicationGeneration = { schema_version: 1, generation_id: targets.generation_id,
    previous_generation_id: original.generation_id, baseline: structuredClone(original.baseline),
    closed_segments: structuredClone([...original.closed_segments, ...(source.replacement ? [source.replacement] : [])]),
    source_evidence: structuredClone([...original.source_evidence, evidence]),
    active_segment: { segment_id: targets.active_segment_id, path: targets.active_segment_path,
      first_record_seq: evidence.last_record_seq + 1, prev_record_hash: evidence.last_record_hash } };
  return encodePlan(source, targets, generation);
}
export function createCompletePublicationPlan(source: CompletePublicationSource, input: unknown, baseline?: PublicationGeneration["baseline"]): TailPublicationPlan {
  if (source.provenance.tip.publication_seq >= PUBLICATION_CHAIN_LIMITS.max_records) {
    throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication record count exhausted.");
  }
  const targets = targetsFor(source, input, []), original = source.publication.generation, summary = source.summary;
  const boundary = completePublicationBoundary(source);
  if (summary.file_sha256 === null || summary.tail !== null || summary.observed_bytes !== summary.valid_prefix_bytes) {
    rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.CandidateNotReady);
  }
  const closed = summary.observed_bytes === 0 ? [] : [{ ...original.active_segment, byte_length: summary.observed_bytes,
    sha256: summary.file_sha256, last_record_seq: boundary.record_seq, last_record_hash: boundary.record_hash }];
  const generation: PublicationGeneration = { schema_version: 1, generation_id: targets.generation_id,
    previous_generation_id: original.generation_id, baseline: structuredClone(baseline ?? original.baseline),
    closed_segments: baseline ? [] : structuredClone([...original.closed_segments, ...closed]), source_evidence: baseline ? [] : structuredClone(original.source_evidence),
    active_segment: { segment_id: targets.active_segment_id, path: targets.active_segment_path,
      first_record_seq: boundary.record_seq + 1, prev_record_hash: boundary.record_hash } };
  return encodePlan(source, targets, generation);
}
function encodePlan(source: PlanSource, targets: TailPublicationTargets, generation: PublicationGeneration): TailPublicationPlan {
  const provenance = source.provenance, generation_bytes = jsonLine(generation);
  const manifest: PublicationManifest = { schema_version: 1, generation_id: targets.generation_id,
    generation_path: targets.generation_path, generation_hash: publicationHash(generation_bytes) };
  if (generation_bytes.length > PUBLICATION_FILE_LIMIT) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  readGeneration(generation_bytes, readManifest(jsonLine(manifest)));
  const { bytes: publication_bytes, record } = encodePublicationRecord({ schema_version: 1, publication_seq: provenance.tip.publication_seq + 1,
    previous_publication_hash: provenance.tip.publication_hash, previous_generation_id: provenance.tip.manifest.generation_id, manifest });
  if (provenance.publication_bytes + publication_bytes.length > PUBLICATION_CHAIN_LIMITS.max_bytes
    || provenance.generation_bytes + generation_bytes.length > PUBLICATION_CHAIN_READ_LIMITS.max_generation_bytes) {
    throw new PublicationReadFailure(PublicationReadCode.PublicationLimit, "Publication metadata byte budget exhausted.");
  }
  return { publication: { manifest, generation }, targets, generation_bytes, publication_bytes,
    publication_path: publicationRecordPath(record.publication_seq),
    next_chain: { publication_seq: record.publication_seq, publication_hash: record.publication_hash, manifest } };
}
