import { createValidator } from "../../../../contracts/src/validation.js";
import { CandidateErrorCode, CandidatePhase } from "./file-verification.js";
import { PUBLICATION_MANIFEST_PATH } from "./publication-types.js";
import type { PublicationView } from "./publication-types.js";
import type { PublicationChainProvenance } from "./publication-chain.js";
import { publicationPath } from "./publication-validation.js";
import { verifyPublicationDataPath } from "./publication-record.js";
import { TailQuarantineTargetsSchema, rejectTailQuarantine } from "./tail-isolation-types.js";
import type { TailQuarantineTargets } from "./tail-isolation-types.js";

const validate = createValidator(TailQuarantineTargetsSchema);
export function checkTailQuarantineTargets(publication: PublicationView, provenance: PublicationChainProvenance, prefixBytes: number, input: unknown): TailQuarantineTargets {
  const checked = validate(input);
  if (!checked.valid) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  const value = checked.value;
  if ((prefixBytes > 0) !== (value.replacement_path !== null)
    || publication.generation.source_evidence.some(evidence => evidence.evidence_id === value.evidence_id)) {
    rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidCandidateInput);
  }
  let targets: TailQuarantineTargets;
  try {
    targets = { evidence_id: value.evidence_id, tail_path: publicationPath(value.tail_path),
      replacement_path: value.replacement_path === null ? null : publicationPath(value.replacement_path) };
    verifyPublicationDataPath(targets.tail_path);
    if (targets.replacement_path !== null) verifyPublicationDataPath(targets.replacement_path);
  } catch { rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget); }
  const generation = publication.generation;
  const paths = new Set([PUBLICATION_MANIFEST_PATH, ...provenance.generation_paths, publication.manifest.generation_path, generation.baseline.path,
    ...generation.closed_segments.map(segment => segment.path), generation.active_segment.path,
    ...generation.source_evidence.flatMap(evidence => [evidence.source_path, evidence.tail_path])].map(path => publicationPath(path).toLowerCase()));
  for (const target of [targets.tail_path, targets.replacement_path]) {
    if (target === null) continue;
    const key = target.toLowerCase();
    if (paths.has(key)) rejectTailQuarantine(CandidatePhase.Prepare, CandidateErrorCode.InvalidPublicationTarget, target);
    paths.add(key);
  }
  return targets;
}
