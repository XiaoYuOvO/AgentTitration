import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { Uuid } from "../../../../contracts/src/common.js";
import { CandidatePreparationStatus } from "./candidate-file.js";
import type { CandidateError, FileReference } from "./file-verification.js";
import type { JournalReadError } from "./journal-segment-types.js";
import type { PublicationView } from "./publication-types.js";
import type { TailIsolationCandidate } from "./tail-isolation-types.js";

const path = Type.String({ minLength: 1 });
export const TailPublicationTargetsSchema = Type.Object({ generation_id: Uuid, generation_path: path,
  active_segment_id: Uuid, active_segment_path: path, manifest_candidate_path: path }, { additionalProperties: false });
export type TailPublicationTargets = Static<typeof TailPublicationTargetsSchema>;
export type TailPublicationPlan = Readonly<{ publication: PublicationView; targets: TailPublicationTargets;
  generation_bytes: Buffer; manifest_bytes: Buffer; expected_manifest_bytes: Buffer }>;
export type TailPublicationPreparation =
  | Readonly<{ status: CandidatePreparationStatus.Prepared; source_publication: PublicationView; publication: PublicationView;
    active_segment_file: FileReference; generation_file: FileReference; manifest_candidate: FileReference }>
  | Readonly<{ status: CandidatePreparationStatus.Failed; path: string | null; error: CandidateError;
    read_error: JournalReadError | null; message: string; candidates: readonly TailIsolationCandidate[] }>;
