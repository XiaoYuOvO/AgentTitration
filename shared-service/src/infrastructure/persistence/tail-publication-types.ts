import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "../../../../contracts/src/common.js";
import { CandidatePreparationStatus } from "./candidate-file.js";
import type { CandidateError, FileReference } from "./file-verification.js";
import type { JournalReadError } from "./journal-segment-types.js";
import type { PublicationReadError, PublicationView } from "./publication-types.js";
import type { PublicationChainSnapshot } from "./publication-chain.js";
import type { TailQuarantineCandidate, TailQuarantineFiles } from "./tail-isolation-types.js";
import { PublicationStatus } from "../../ports/platform.js";
import type { CreateOnlyPublicationPort } from "../../ports/platform.js";
import type { RecoveryPublicationSession } from "./tail-publication.js";
import type { PublishedJournalReader } from "./published-journal-reader.js";

export type PreparedRecoveryPublication = Extract<TailPublicationPreparation, { status: CandidatePreparationStatus.Prepared }>;
export type TailPublicationFiles = TailQuarantineFiles & CreateOnlyPublicationPort;
type CommitFailure = Readonly<{ path: string | null; reader: null; error: CandidateError; publication_error: PublicationReadError | null }>;
export type TailPublicationCommitResult =
  | Readonly<{ status: PublicationStatus.Published; publication_path: string; reader: PublishedJournalReader; error: null; publication_error: null }>
  | (Readonly<{ status: PublicationStatus.Unchanged }> & CommitFailure)
  | (Readonly<{ status: PublicationStatus.Uncertain }> & CommitFailure);

const path = Type.String({ minLength: 1 });
export const TailPublicationTargetsSchema = Type.Object({ generation_id: Uuid, generation_path: path,
  active_segment_id: Uuid, active_segment_path: path, publication_candidate_path: path }, { additionalProperties: false });
export type TailPublicationTargets = Static<typeof TailPublicationTargetsSchema>;
export type TailPublicationPlan = Readonly<{ publication: PublicationView; targets: TailPublicationTargets;
  generation_bytes: Buffer; publication_bytes: Buffer; next_chain: PublicationChainSnapshot; publication_path: string }>;
export type TailPublicationPreparation =
  | Readonly<{ status: CandidatePreparationStatus.Prepared; source_publication: PublicationView; publication: PublicationView;
    source_chain: PublicationChainSnapshot; next_chain: PublicationChainSnapshot; publication_path: string;
    active_segment_file: FileReference; generation_file: FileReference; publication_candidate: FileReference; session: RecoveryPublicationSession }>
  | Readonly<{ status: CandidatePreparationStatus.Failed; path: string | null; error: CandidateError;
    read_error: JournalReadError | null; publication_error: PublicationReadError | null; message: string; candidates: readonly TailQuarantineCandidate[] }>;
