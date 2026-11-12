import { EntityKind } from "../../../contracts/src/common.js";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { ObservationKind, TransportPhase, WriteOutcome } from "../../../contracts/src/journal.js";
import { FileStatus } from "../../src/ports/platform.js";
import type { FileHandle, FileResult, PlatformFault } from "../../src/ports/platform.js";
import { GENESIS_HASH } from "../../src/infrastructure/persistence/journal-codec.js";
import type { JournalReadPort } from "../../src/infrastructure/persistence/journal-segment-types.js";
import { createSimulationJournalCodec } from "../../src/infrastructure/persistence/simulation-journal-codec.js";
import type { TaskLogSnapshot } from "../../src/infrastructure/persistence/task-log-types.js";
import { createActionContext, fixtureId } from "./action-context.js";
import { recoveryCommitFixture } from "./recovery-commit.js";

export const taskLogFault: PlatformFault = { operation: "read", phase: "read", code: "injected", platform_code: null,
  message: "Injected task log fault.", write_outcome: WriteOutcome.NotStarted };
export class TaskLogFiles implements JournalReadPort {
  readonly handles = new Map<symbol, string>(); opened = 0; closed = 0; chunkCap = 17;
  readonly reads: { path: string; offset: number; max_bytes: number }[] = [];
  readFault: PlatformFault | null = null; closeFault: PlatformFault | null = null;
  constructor(readonly data: Record<string, Buffer>) {}
  async open(path: string): Promise<FileResult<FileHandle>> {
    const handle = { id: Symbol(path) }; this.handles.set(handle.id, path); this.opened++;
    return { status: FileStatus.Ok, value: handle };
  }
  async read(handle: FileHandle, input: { offset: number; max_bytes: number }): Promise<FileResult<{ bytes: Uint8Array; eof: boolean }>> {
    if (this.readFault) return { status: FileStatus.Fault, error: this.readFault };
    const path = this.handles.get(handle.id); if (!path) throw new Error("Unknown task log handle.");
    this.reads.push({ path, ...input }); const data = this.data[path]!;
    const bytes = data.subarray(input.offset, input.offset + Math.min(this.chunkCap, input.max_bytes));
    return { status: FileStatus.Ok, value: { bytes, eof: input.offset + bytes.length >= data.length } };
  }
  async close(handle: FileHandle): Promise<FileResult<void>> {
    this.closed++; if (this.closeFault) return { status: FileStatus.Fault, error: this.closeFault };
    this.handles.delete(handle.id); return { status: FileStatus.Ok, value: undefined };
  }
}
export function taskLogFixture() {
  const codec = createSimulationJournalCodec(), base = createActionContext(), task_id = base.task.entity_id, other_id = fixtureId(1100), instance = fixtureId(1101);
  const segments = [fixtureId(1102), fixtureId(1103)] as const;
  const observation = (id: string) => ({ event_type: JournalEventType.DeviceObservation, correlation: { task_id: id }, payload: {
    fact_key: "task-log/中文🙂", operation_id: fixtureId(1104), originating_service_instance_id: instance,
    originating_communication_generation: fixtureId(1105), observed_communication_generation: fixtureId(1105), pico_request_id: 1,
    observed_at: "1970-01-01T00:00:01.000Z", evidence_id: fixtureId(1106),
    observation: { kind: ObservationKind.Transport, phase: TransportPhase.WriteCompleted, code: "中文🙂" } } });
  const first = codec.encode(observation(task_id), { record_seq: 1, event_id: fixtureId(1110), recorded_at: "1970-01-01T00:00:01.000Z",
    service_instance_id: instance, segment_id: segments[0], prev_record_hash: GENESIS_HASH });
  const second = codec.encode(observation(other_id), { record_seq: 2, event_id: fixtureId(1111), recorded_at: "1970-01-01T00:00:02.000Z",
    service_instance_id: instance, segment_id: segments[1], prev_record_hash: first.record.record_hash });
  const other = { ...base.task, entity_id: other_id, value: { ...base.task.value, task_id: other_id } };
  const { draft } = recoveryCommitFixture({ recovery_event_id: fixtureId(1112), now_ms: 3000, device: base.device, tasks: [base.task, other], inventories: base.inventories },
    second.record, fixtureId(1113), fixtureId(1114));
  const { event_type, correlation, payload, ...fields } = draft;
  const third = codec.encode({ event_type, correlation, payload: { ...payload, ...fields } }, { record_seq: 3, event_id: fixtureId(1112),
    recorded_at: "1970-01-01T00:00:03.000Z", service_instance_id: instance, segment_id: segments[1], prev_record_hash: second.record.record_hash });
  const snapshot: TaskLogSnapshot = { ranges: [
    { path: "first.jsonl", segment_id: segments[0], byte_length: first.bytes.length, first_record_seq: 1, prev_record_hash: GENESIS_HASH,
      last_record_seq: 1, last_record_hash: first.record.record_hash },
    { path: "active.jsonl", segment_id: segments[1], byte_length: second.bytes.length + third.bytes.length, first_record_seq: 2,
      prev_record_hash: first.record.record_hash, last_record_seq: 3, last_record_hash: third.record.record_hash }], through: third.record };
  const files = new TaskLogFiles({ "first.jsonl": Buffer.from(first.bytes), "active.jsonl": Buffer.concat([second.bytes, third.bytes]) });
  const tasks = draft.changes.flatMap(change => change.entity_kind === EntityKind.Task ? [change.replacement] : []);
  return { codec, snapshot, files, task_id, other_id, first, second, third, tasks };
}
