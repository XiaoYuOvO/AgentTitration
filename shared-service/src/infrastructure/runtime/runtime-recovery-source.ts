import { randomUUID } from "node:crypto";
import { FileStatus } from "../../ports/platform.js";
import { CandidatePreparationStatus } from "../persistence/candidate-file.js";
import { PublicationReadStatus } from "../persistence/publication-types.js";
import type { PublicationReadResult } from "../persistence/publication-types.js";
import type { PublishedJournalReader } from "../persistence/published-journal-reader.js";
import { prepareTailQuarantine } from "../persistence/tail-quarantine.js";
import { prepareCompletePublication, prepareTailPublication } from "../persistence/tail-publication.js";
import type { TailPublicationPreparation, TailPublicationTargets } from "../persistence/tail-publication-types.js";
import { RuntimeRecoveryCode, RuntimeRecoveryFailure } from "./runtime-recovery-types.js";
import type { RuntimeRecoveryFiles } from "./runtime-recovery-types.js";

type RecoverableStatus = PublicationReadStatus.VerifiedPrefix | PublicationReadStatus.IncompleteTail;
type SourceContext<S extends RecoverableStatus = RecoverableStatus> = Readonly<{ files: RuntimeRecoveryFiles; reader: PublishedJournalReader;
  loaded: Extract<PublicationReadResult, { status: S }>; targets: TailPublicationTargets }>;
abstract class SourcePreparation<S extends RecoverableStatus> {
  abstract prepare(context: SourceContext<S>): Promise<TailPublicationPreparation>;
}
class CompletePreparation extends SourcePreparation<PublicationReadStatus.VerifiedPrefix> {
  override prepare({ files, reader, targets }: SourceContext<PublicationReadStatus.VerifiedPrefix>): Promise<TailPublicationPreparation> {
    return prepareCompletePublication(reader, files, targets);
  }
}
class TailPreparation extends SourcePreparation<PublicationReadStatus.IncompleteTail> {
  override async prepare({ files, reader, loaded, targets }: SourceContext<PublicationReadStatus.IncompleteTail>): Promise<TailPublicationPreparation> {
    for (const path of ["recovery", "recovery/tails"]) {
      const directory = await files.ensureDirectory(path);
      if (directory.status === FileStatus.Fault) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.FileFailed, { platform_fault: directory.error });
    }
    const id = randomUUID(), summary = loaded.segments.at(-1)!;
    const isolated = await prepareTailQuarantine(reader, files, { evidence_id: id, tail_path: `recovery/tails/${id}.bin`,
      replacement_path: summary.valid_prefix_bytes === 0 ? null : `journal/isolated-${id}.jsonl` });
    if (isolated.status !== CandidatePreparationStatus.Prepared) throw new RuntimeRecoveryFailure(RuntimeRecoveryCode.CandidateFailed, { isolation: isolated });
    return prepareTailPublication(isolated, files, targets);
  }
}
const handlers: { readonly [S in RecoverableStatus]: SourcePreparation<S> } = Object.freeze({
  [PublicationReadStatus.VerifiedPrefix]: new CompletePreparation(), [PublicationReadStatus.IncompleteTail]: new TailPreparation(),
});
export function prepareRuntimeRecoverySource<S extends RecoverableStatus>(status: S, context: SourceContext<S>): Promise<TailPublicationPreparation> {
  return handlers[status].prepare(context);
}
