import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "../../../../contracts/src/common.js";
import { WriteOutcome } from "../../../../contracts/src/journal.js";
import type { AtomicFilePort, PlatformFault } from "../../ports/platform.js";
import { CandidatePreparationStatus } from "./candidate-file.js";
import type { CandidateCreationState } from "./candidate-file.js";
import { CandidatePhase, candidateError } from "./file-verification.js";
import type { CandidateError, CandidateErrorCode } from "./file-verification.js";
import type { JournalReadPort } from "./journal-segment-types.js";
import type { PublicationGeneration, PublicationView } from "./publication-types.js";
import type { SourceEvidence } from "./source-evidence-types.js";
import type { PublicationChainProvenance } from "./publication-chain.js";

export interface TailIsolationFiles extends JournalReadPort, Pick<AtomicFilePort, "createExclusive" | "openExisting" | "appendFull" | "sync"> {}
const path = Type.String({ minLength: 1 });
export const TailIsolationTargetsSchema = Type.Object({ evidence_id: Uuid, tail_path: path,
  replacement_path: Type.Union([path, Type.Null()]) }, { additionalProperties: false });
export type TailIsolationTargets = Static<typeof TailIsolationTargetsSchema>;
export type TailIsolationContext = Readonly<{ publication: PublicationView; provenance: PublicationChainProvenance; evidence: SourceEvidence; replacement_path: string | null }>;
export type TailIsolationCandidate = Readonly<{ path: string; state: CandidateCreationState }>;
export type TailIsolationCloseFault = Readonly<{ path: string; fault: PlatformFault }>;
export type TailIsolationPreparation =
  | Readonly<{ status: CandidatePreparationStatus.Prepared; publication: PublicationView; provenance: PublicationChainProvenance; evidence: SourceEvidence;
    replacement: PublicationGeneration["closed_segments"][number] | null }>
  | Readonly<{ status: CandidatePreparationStatus.Failed; path: string | null; error: CandidateError;
    candidates: readonly TailIsolationCandidate[]; close_faults: readonly TailIsolationCloseFault[] }>;
export type PreparedTailIsolation = Extract<TailIsolationPreparation, { status: CandidatePreparationStatus.Prepared }>;
export class TailIsolationFailure extends Error {
  constructor(readonly error: CandidateError, readonly path: string | null) {
    super(`Tail isolation failed at ${error.phase}: ${error.code}`); this.name = "TailIsolationFailure";
  }
}
export function rejectTailIsolation(phase: CandidatePhase, code: CandidateErrorCode, path: string | null = null): never {
  throw new TailIsolationFailure(candidateError(phase, code, WriteOutcome.NotStarted), path);
}
