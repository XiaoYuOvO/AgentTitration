import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import type { Principal } from "../../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../../contracts/src/service-requests.js";
import type { TaskLogEntry, TaskLogsGetInput, TaskLogsPage } from "../../../../contracts/src/task-log.js";
import type { TaskLogQueryPort } from "../../ports/task-logs.js";
import { TaskLogCursor, TaskLogCursorError } from "../persistence/task-log-cursor.js";
import type { TaskLogCapture } from "../persistence/task-log-cursor.js";
import { TaskLogReader } from "../persistence/task-log-reader.js";
import { DEFAULT_TASK_LOG_LIMITS } from "../persistence/task-log-types.js";
import type { TaskLogRange, TaskLogSnapshot, TaskLogPosition } from "../persistence/task-log-types.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";
import type { DiagnosticTimelinePage } from "../../../../contracts/src/diagnostic-timeline.js";
import { diagnosticTimelineRow } from "../persistence/diagnostic-timeline-row.js";

type CurrentRanges = Readonly<{ closed_ranges: readonly TaskLogRange[];
  active_range: Pick<TaskLogRange, "path" | "segment_id" | "first_record_seq" | "prev_record_hash">;
  capture: TaskLogCapture }>;
type Options = Readonly<{ service_instance_id: string; files: JournalReadPort;
  current: () => CurrentRanges;
  withLogRead?: <T>(operation: () => Promise<T>) => Promise<T>;
  archived?: (task_id: string) => readonly TaskLogEntry[];
  pruned?: (task_id: string) => boolean; page_default: number; page_max: number }>;
export class RuntimeTaskLogs implements TaskLogQueryPort {
  private readonly cursor: TaskLogCursor;
  private readonly timelineCursor: TaskLogCursor;
  constructor(private readonly options: Options) {
    this.cursor = new TaskLogCursor(options.service_instance_id);
    this.timelineCursor = new TaskLogCursor(options.service_instance_id);
  }
  async timeline(principal: Principal, token: string | undefined, deviceId?: string): Promise<QueryResult<DiagnosticTimelinePage>> {
    const run = async (): Promise<QueryResult<DiagnosticTimelinePage>> => {
      const current = this.options.current(), identity = this.options.service_instance_id;
      const state = token ? this.timelineCursor.read(token, principal, identity) : null, capture = state ?? current.capture;
      const snapshot = this.snapshot(current, capture), reader = new TaskLogReader(this.options.files, snapshot);
      const page = await reader.project({ limit: Math.min(200, this.options.page_max), ...(state && { position: state.position }) }, r => diagnosticTimelineRow(r, deviceId));
      return { status: QueryStatus.Ok, data: { items: page.items, through_record_seq: page.through_record_seq, through_record_hash: page.through_record_hash,
        first_available_seq: (snapshot.baseline?.record_seq ?? 0) + 1, next_cursor: page.next_position && this.timelineCursor.write(principal, identity, capture, page.next_position) } };
    };
    try { return await (this.options.withLogRead ? this.options.withLogRead(run) : run()); }
    catch (cause) { return { status: QueryStatus.Rejected, error: { code: cause instanceof TaskLogCursorError ? ApiErrorCode.InvalidRequest : ApiErrorCode.StorageUnavailable,
      message: cause instanceof TaskLogCursorError ? "时间线游标失效，请重新查询。" : "运行日志验证或读取失败。", details: null } }; }
  }
  async read(principal: Principal, input: TaskLogsGetInput): Promise<QueryResult<TaskLogsPage>> {
    const read = () => this.readPage(principal, input);
    return this.options.withLogRead ? this.options.withLogRead(read) : read();
  }
  private async readPage(principal: Principal, input: TaskLogsGetInput): Promise<QueryResult<TaskLogsPage>> {
    const task_id = input.task_id.toLowerCase(), limit = input.limit ?? this.options.page_default;
    if (limit > this.options.page_max) return { status: QueryStatus.Rejected,
      error: { code: ApiErrorCode.InvalidRequest, message: "任务日志页条数超出允许范围。", details: null } };
    try {
      const current = this.options.current(), state = input.cursor === undefined ? null : this.cursor.read(input.cursor, principal, task_id);
      const selected = state ?? current.capture;
      const capture: TaskLogCapture = { durable_offset: selected.durable_offset, segment_id: selected.segment_id,
        through_record_seq: selected.through_record_seq, through_record_hash: selected.through_record_hash };
      if (this.options.pruned?.(task_id)) return { status: QueryStatus.Ok, data: { pruned: true, items: [],
        through_record_seq: current.capture.through_record_seq, through_record_hash: current.capture.through_record_hash, next_cursor: null } };
      const data = await this.page(current, capture, principal, task_id, limit, state?.position);
      return { status: QueryStatus.Ok, data };
    } catch (cause) {
      if (cause instanceof TaskLogCursorError) return { status: QueryStatus.Rejected,
        error: { code: ApiErrorCode.InvalidRequest, message: "任务日志游标无效或已失效，请重新开始查询。", details: null } };
      return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "权威任务日志读取失败。",
        details: cause instanceof JournalReadFailure ? { phase: cause.detail.phase, code: cause.detail.code } : null } };
    }
  }
  private async page(current: CurrentRanges, capture: TaskLogCapture, principal: Principal, task_id: string, limit: number,
    position?: TaskLogPosition): Promise<TaskLogsPage> {
    const archived = this.options.archived?.(task_id) ?? [];
    const first = current.closed_ranges[0] ?? current.active_range;
    const baseline = { record_seq: first.first_record_seq - 1, record_hash: first.prev_record_hash };
    const page = (items: readonly TaskLogEntry[], next: TaskLogPosition | null) => ({ items, through_record_seq: capture.through_record_seq,
      through_record_hash: capture.through_record_hash, next_cursor: next && this.cursor.write(principal, task_id, capture, next) });
    if (position && capture.through_record_seq <= baseline.record_seq) {
      const rows = position.archive_index === undefined ? archived.filter(entry => entry.record_seq > position.previous.record_seq)
        : archived.slice(position.archive_index);
      const available = rows.filter(entry => entry.record_seq <= capture.through_record_seq), items = available.slice(0, limit);
      const last = items.at(-1);
      return page(items, last && items.length < available.length
        ? { range_index: 0, byte_offset: 0, previous: { record_seq: last.record_seq, record_hash: last.record_hash } } : null);
    }
    const snapshot = this.snapshot(current, capture), reader = new TaskLogReader(this.options.files, snapshot,
      { ...DEFAULT_TASK_LOG_LIMITS, page_max: this.options.page_max });
    const offset = position?.archive_index ?? 0;
    const scanArchive = !position || position.archive_index !== undefined;
    const items = scanArchive ? archived.slice(offset, offset + limit) : [];
    if (items.length === limit) {
      const next = offset + items.length;
      return page(items, { range_index: 0, byte_offset: 0, previous: baseline, ...(next < archived.length ? { archive_index: next } : {}) });
    }
    const tail = await reader.read({ task_id, limit: limit - items.length, ...(!scanArchive && position ? { position } : {}) });
    return page([...items, ...tail.items], tail.next_position);
  }
  private snapshot(current: CurrentRanges, capture: TaskLogCapture): TaskLogSnapshot {
    const { closed_ranges, active_range } = current;
    const active = capture.segment_id === active_range.segment_id;
    const index = active ? closed_ranges.length : closed_ranges.findIndex(range => range.segment_id === capture.segment_id);
    if (index < 0) throw new TaskLogCursorError();
    const range = active ? active_range : closed_ranges[index]!;
    const end = active ? current.capture : {
      durable_offset: closed_ranges[index]!.byte_length, through_record_seq: closed_ranges[index]!.last_record_seq,
    };
    if (capture.durable_offset > end.durable_offset || capture.through_record_seq > end.through_record_seq) throw new TaskLogCursorError();
    const first = closed_ranges[0] ?? active_range;
    return { baseline: { record_seq: first.first_record_seq - 1, record_hash: first.prev_record_hash }, ranges: [...closed_ranges.slice(0, index), { ...range, byte_length: capture.durable_offset,
      last_record_seq: capture.through_record_seq, last_record_hash: capture.through_record_hash }],
    through: { record_seq: capture.through_record_seq, record_hash: capture.through_record_hash } };
  }
}
