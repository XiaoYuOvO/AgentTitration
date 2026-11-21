import type { PublishedJournalReader } from "./published-journal-reader.js";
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

export interface TailQuarantineFiles extends JournalReadPort, Pick<AtomicFilePort, "createExclusive" | "openExisting" | "appendFull" | "sync"> {}
const path = Type.String({ minLength: 1 });
export const TailQuarantineTargetsSchema = Type.Object({ evidence_id: Uuid, tail_path: path,
  replacement_path: Type.Union([path, Type.Null()]) }, { additionalProperties: false });
export type TailQuarantineTargets = Static<typeof TailQuarantineTargetsSchema>;
export type TailQuarantineContext = Readonly<{ publication: PublicationView; provenance: PublicationChainProvenance; evidence: SourceEvidence; replacement_path: string | null }>;
export type TailQuarantineCandidate = Readonly<{ path: string; state: CandidateCreationState }>;
export type TailQuarantineCloseFault = Readonly<{ path: string; fault: PlatformFault }>;
export type TailQuarantinePreparation =
  | Readonly<{ status: CandidatePreparationStatus.Prepared; publication: PublicationView; provenance: PublicationChainProvenance; evidence: SourceEvidence;
    replacement: PublicationGeneration["closed_segments"][number] | null; reader: PublishedJournalReader }>
  | Readonly<{ status: CandidatePreparationStatus.Failed; path: string | null; error: CandidateError;
    candidates: readonly TailQuarantineCandidate[]; close_faults: readonly TailQuarantineCloseFault[] }>;
export type PreparedTailQuarantine = Extract<TailQuarantinePreparation, { status: CandidatePreparationStatus.Prepared }>;
export class TailQuarantineFailure extends Error {
  constructor(readonly error: CandidateError, readonly path: string | null) {
    super(`Tail isolation failed at ${error.phase}: ${error.code}`); this.name = "TailQuarantineFailure";
  }
}
export function rejectTailQuarantine(phase: CandidatePhase, code: CandidateErrorCode, path: string | null = null): never {
  throw new TailQuarantineFailure(candidateError(phase, code, WriteOutcome.NotStarted), path);
}
