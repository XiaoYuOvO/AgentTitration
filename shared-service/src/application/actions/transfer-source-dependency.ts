import type { DependencyVersions, TransferProgress } from "../../../../contracts/src/action-subprogress.js";
import type { Source } from "../../../../contracts/src/plan.js";
import { SourceContainerKind, type SourceContainer } from "../../../../contracts/src/sources.js";
import { findUnique } from "../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

type TransferSourceState = Readonly<{
  action: Readonly<{ source: Source }>;
  actionProgress: Readonly<{ dependency_versions: DependencyVersions }>;
  transfer: TransferProgress;
}>;

function requireSourceDependency(source: SourceContainer | undefined, { actionProgress, transfer }: TransferSourceState): void {
  if (!source?.active || source.source_id !== transfer.source_id || source.batch_id !== transfer.batch_id) throw new TransferPositionError();
  const captured = actionProgress.dependency_versions.sources, dependency = captured[0];
  if (captured.length !== 1 || dependency?.source_id !== source.source_id || dependency.batch_id !== source.batch_id
    || dependency.source_version !== source.version || dependency.inventory_id !== source.source_id) throw new TransferPositionError();
}

export function requireAddSourceDependency(definition: ValidatedTaskDefinition, state: TransferSourceState): void {
  const { x, y } = state.action.source;
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.grid.x === x && entry.grid.y === y);
  requireSourceDependency(source, state);
}

export function requireActiveSourceDependency(definition: ValidatedTaskDefinition, state: TransferSourceState): void {
  const { x, y } = state.action.source;
  const source = findUnique(definition.snapshot.sources, entry => entry.kind === SourceContainerKind.Grid && entry.active && entry.grid.x === x && entry.grid.y === y);
  requireSourceDependency(source, state);
}
