import { posix } from "node:path";
import { createValidator } from "../../../../contracts/src/validation.js";
import { canonicalJson } from "./canonical-json.js";
import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import { PUBLICATION_FILE_LIMIT, PUBLICATION_MANIFEST_PATH } from "./publication-types.js";
import type { PublicationGeneration, PublicationManifest } from "./publication-types.js";
import { publicationHash, publicationPath, readGeneration, readManifest } from "./publication-validation.js";
import { rejectTailIsolation } from "./tail-isolation-types.js";
import type { PreparedTailIsolation } from "./tail-isolation-types.js";
import { TailPublicationTargetsSchema } from "./tail-publication-types.js";
import type { TailPublicationPlan, TailPublicationTargets } from "./tail-publication-types.js";

const validate = createValidator(TailPublicationTargetsSchema);
const jsonLine = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`);
function targetsFor(source: PreparedTailIsolation, input: unknown): TailPublicationTargets {
  const checked = validate(input);
  if (!checked.valid) rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  const value = checked.value, generation = source.publication.generation;
  const segmentIds = new Set([generation.active_segment.segment_id, ...generation.closed_segments.map(segment => segment.segment_id),
    ...generation.source_evidence.map(evidence => evidence.segment_id)]);
  if (value.generation_id === generation.generation_id || segmentIds.has(value.active_segment_id)) {
    rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  }
  let targets: TailPublicationTargets;
  try {
    targets = { generation_id: value.generation_id, active_segment_id: value.active_segment_id,
      generation_path: publicationPath(value.generation_path), active_segment_path: publicationPath(value.active_segment_path),
      manifest_candidate_path: publicationPath(value.manifest_candidate_path) };
  } catch { rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget); }
  const paths = new Set([PUBLICATION_MANIFEST_PATH, source.publication.manifest.generation_path, generation.baseline.path,
    ...generation.closed_segments.map(segment => segment.path), generation.active_segment.path,
    ...generation.source_evidence.flatMap(evidence => [evidence.source_path, evidence.tail_path]), source.evidence.tail_path,
    ...(source.replacement ? [source.replacement.path] : [])].map(publicationPath));
  for (const target of [targets.generation_path, targets.active_segment_path, targets.manifest_candidate_path]) {
    if (paths.has(target)) rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget, target);
    paths.add(target);
  }
  if (posix.dirname(targets.manifest_candidate_path) !== posix.dirname(PUBLICATION_MANIFEST_PATH)) {
    rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget, targets.manifest_candidate_path);
  }
  return targets;
}
export function createTailPublicationPlan(source: PreparedTailIsolation, input: unknown): TailPublicationPlan {
  const targets = targetsFor(source, input), original = source.publication.generation, evidence = source.evidence;
  const generation: PublicationGeneration = { schema_version: 1, generation_id: targets.generation_id,
    previous_generation_id: original.generation_id, baseline: structuredClone(original.baseline),
    closed_segments: structuredClone([...original.closed_segments, ...(source.replacement ? [source.replacement] : [])]),
    source_evidence: structuredClone([...original.source_evidence, evidence]),
    active_segment: { segment_id: targets.active_segment_id, path: targets.active_segment_path,
      first_record_seq: evidence.last_record_seq + 1, prev_record_hash: evidence.last_record_hash } };
  const generation_bytes = jsonLine(generation);
  const manifest: PublicationManifest = { schema_version: 1, generation_id: targets.generation_id,
    generation_path: targets.generation_path, generation_hash: publicationHash(generation_bytes) };
  const manifest_bytes = jsonLine(manifest);
  if (generation_bytes.length > PUBLICATION_FILE_LIMIT || manifest_bytes.length > PUBLICATION_FILE_LIMIT) {
    rejectTailIsolation(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  }
  readGeneration(generation_bytes, readManifest(manifest_bytes));
  return { publication: { manifest, generation }, targets,
    generation_bytes, manifest_bytes, expected_manifest_bytes: jsonLine(source.publication.manifest) };
}
