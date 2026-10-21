import type { BusinessCommitDraft, CommitResult, DurableReceipt, FactDraft, WriteResult } from "../../../contracts/src/journal.js";
import type { JsonObject, JsonValue } from "../../../contracts/src/runtime.js";

export interface AuthoritativeFactPort {
  recordFact(draft: FactDraft): Promise<WriteResult>;
}
export interface BusinessCommitPort<
  E extends { entity_kind: string; entity_id: string; version: number },
  P extends JsonObject,
> {
  commit(draft: BusinessCommitDraft<E, P>): Promise<CommitResult>;
}
export type RecoveryReport<E> = Readonly<{
  storage_status: "verified" | "read_only";
  last_durable_boundary: DurableReceipt | null;
  entities: readonly E[];
  unresolved_operation_ids: readonly string[];
  protected_evidence_paths: readonly string[];
  blockers: readonly string[];
}>;
export interface RecoveryPort<E> {
  recover(input: Readonly<{ service_instance_id: string }>): Promise<RecoveryReport<E>>;
}
export type Snapshot<E> = Readonly<{
  schema_version: 1;
  through_record_seq: number;
  through_record_hash: string;
  entities: readonly E[];
}>;
export interface SnapshotPort<E> {
  load(): Promise<Snapshot<E> | null>;
  save(snapshot: Snapshot<E>): Promise<void>;
}
export type DiagnosticRecord = Readonly<{
  recorded_at: string;
  level: "error" | "warn" | "info" | "debug";
  event: string;
  service_instance_id: string;
  fields: Readonly<Record<string, JsonValue>>;
}>;
export interface DiagnosticSink {
  emit(record: DiagnosticRecord): void;
  status(): Readonly<{ degraded: boolean; dropped_records: number; dropped_bytes: number }>;
}
