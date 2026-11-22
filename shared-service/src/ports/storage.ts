import type { PrunedTaskView } from "../../../contracts/src/service-requests.js";
import { StorageStatus } from "../../../contracts/src/service-requests.js";
export enum DiagnosticLevel {
  Error = "error",
  Warn = "warn",
  Info = "info",
  Debug = "debug",
}
import type { BusinessCommitDraft, CommitResult, DurableReceipt, FactDraft, WriteResult } from "../../../contracts/src/journal.js";
import type { JsonObject, JsonValue } from "../../../contracts/src/runtime.js";
import type { SimulationInventoryEntity } from "../../../contracts/src/inventory.js";
import type { SimulationDeviceEntity } from "../../../contracts/src/simulation-device.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { SimulationBusinessEntity, SimulationBusinessPayload } from "../../../contracts/src/simulation-commit.js";

export interface AuthoritativeFactPort {
  recordFact(draft: FactDraft): Promise<WriteResult>;
}
export interface BusinessCommitPort<
  E extends { entity_kind: string; entity_id: string; version: number },
  P extends JsonObject,
> {
  commit(draft: BusinessCommitDraft<E, P>, authorizeWrite?: () => boolean): Promise<CommitResult>;
}
export interface SimulationBusinessPort extends BusinessCommitPort<SimulationBusinessEntity, SimulationBusinessPayload> {
  commitFromCurrent?(build: () => BusinessCommitDraft<SimulationBusinessEntity, SimulationBusinessPayload>): Promise<CommitResult>;
  peekTask?(task_id: string): SimulationTaskEntity | null;
  peekDevice?(device_id: string): SimulationDeviceEntity | null;
  peekInventory?(source_id: string): SimulationInventoryEntity | null;
  readPrunedTask?(id: string): PrunedTaskView | null;
  readTask(task_id: string): SimulationTaskEntity | null;
  readDevice(device_id: string): SimulationDeviceEntity | null;
  readInventory(source_id: string): SimulationInventoryEntity | null;
}
export type RecoveryReport<E> = Readonly<{
  storage_status: StorageStatus.Verified | StorageStatus.ReadOnly;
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
  level: DiagnosticLevel;
  event: string;
  service_instance_id: string;
  fields: Readonly<Record<string, JsonValue>>;
}>;
export interface DiagnosticSink {
  emit(record: DiagnosticRecord): void;
  status(): Readonly<{ degraded: boolean; dropped_records: number; dropped_bytes: number }>;
}
