import { CleanStage, type CleanProgress, type DependencyVersions, type TransferProgress } from "../../../../../contracts/src/action-subprogress.js";
import type { Source } from "../../../../../contracts/src/plan.js";
import { SourceContainerKind, type SourceContainer } from "../../../../../contracts/src/sources.js";
import { findUnique } from "../../../domain/collections.js";
import type { ValidatedTaskDefinition } from "../../../domain/validated-task.js";
import { TransferPositionError } from "./position-motion.js";

type TransferSourceState = Readonly<{
  action: Readonly<{ source: Source }>;
  actionProgress: Readonly<{ dependency_versions: DependencyVersions }>;
  transfer: TransferProgress;
}>;

type CapturedSources = DependencyVersions["sources"];

function capturedSourceMatches(source: SourceContainer, sources: CapturedSources): boolean {
  const captured = sources[0];
  return sources.length === 1 && captured !== undefined && captured.source_id === source.source_id
    && captured.batch_id === source.batch_id && captured.source_version === source.version;
}

export function waterSourceDependencyMatches(definition: ValidatedTaskDefinition, sourceId: string, sources: CapturedSources): boolean {
  const source = definition.snapshot.sources.find(entry => entry.source_id === sourceId);
  return source !== undefined && capturedSourceMatches(source, sources);
}

export function cleanCycleSourceMatches(definition: ValidatedTaskDefinition, clean: Pick<CleanProgress, "stage" | "cycle_index">, sources: CapturedSources): boolean {
  if (clean.cycle_index === 0 || (clean.stage !== CleanStage.IntakeValve && clean.stage !== CleanStage.Aspirate)) return true;
  const source = findUnique(definition.snapshot.sources, entry => entry.source_id === definition.snapshot.bindings.syringe_clean);
  return source !== undefined && source.active && capturedSourceMatches(source, sources) && sources[0]?.inventory_id === source.source_id;
}

function requireSourceDependency(source: SourceContainer | undefined, { actionProgress, transfer }: TransferSourceState): void {
  if (!source?.active || source.source_id !== transfer.source_id || source.batch_id !== transfer.batch_id) throw new TransferPositionError();
  const captured = actionProgress.dependency_versions.sources;
  if (!capturedSourceMatches(source, captured) || captured[0]?.inventory_id !== source.source_id) throw new TransferPositionError();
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
