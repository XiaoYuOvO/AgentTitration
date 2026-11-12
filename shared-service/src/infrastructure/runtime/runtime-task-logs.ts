import { ApiErrorCode } from "../../../../contracts/src/runtime.js";
import type { Principal } from "../../../../contracts/src/runtime.js";
import { QueryStatus } from "../../../../contracts/src/service-requests.js";
import type { QueryResult } from "../../../../contracts/src/service-requests.js";
import type { TaskLogsGetInput, TaskLogsPage } from "../../../../contracts/src/task-log.js";
import { immutableCopy } from "../../domain/collections.js";
import type { TaskLogQueryPort } from "../../ports/task-logs.js";
import { TaskLogCursor, TaskLogCursorError } from "../persistence/task-log-cursor.js";
import type { TaskLogCapture } from "../persistence/task-log-cursor.js";
import { TaskLogReader } from "../persistence/task-log-reader.js";
import { DEFAULT_TASK_LOG_LIMITS } from "../persistence/task-log-types.js";
import type { TaskLogRange, TaskLogSnapshot } from "../persistence/task-log-types.js";
import { JournalReadFailure } from "../persistence/journal-segment-types.js";
import type { JournalReadPort } from "../persistence/journal-segment-types.js";

type Options = Readonly<{ service_instance_id: string; files: JournalReadPort; closed_ranges: readonly TaskLogRange[];
  active_range: Pick<TaskLogRange, "path" | "segment_id" | "first_record_seq" | "prev_record_hash">;
  current: () => TaskLogCapture; page_default: number; page_max: number }>;
export class RuntimeTaskLogs implements TaskLogQueryPort {
  private readonly cursor: TaskLogCursor;
  private readonly options: Options;
  constructor(options: Options) {
    if (!Number.isSafeInteger(options.page_default) || !Number.isSafeInteger(options.page_max) || options.page_default < 1 || options.page_default > options.page_max) throw new RangeError("Invalid task log page limits.");
    this.options = { ...options, closed_ranges: immutableCopy(options.closed_ranges), active_range: immutableCopy(options.active_range) };
    this.cursor = new TaskLogCursor(options.service_instance_id);
  }
  async read(principal: Principal, input: TaskLogsGetInput): Promise<QueryResult<TaskLogsPage>> {
    const task_id = input.task_id.toLowerCase(), limit = input.limit ?? this.options.page_default;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > this.options.page_max) return { status: QueryStatus.Rejected,
      error: { code: ApiErrorCode.InvalidRequest, message: "任务日志页条数超出允许范围。", details: null } };
    try {
      const current = this.options.current(), state = input.cursor === undefined ? null : this.cursor.read(input.cursor, principal, task_id);
      const selected = state ?? current, capture: TaskLogCapture = { durable_offset: selected.durable_offset,
        through_record_seq: selected.through_record_seq, through_record_hash: selected.through_record_hash };
      if (capture.durable_offset > current.durable_offset || capture.through_record_seq > current.through_record_seq) throw new TaskLogCursorError();
      const reader = new TaskLogReader(this.options.files, this.snapshot(capture), { ...DEFAULT_TASK_LOG_LIMITS, page_max: this.options.page_max });
      const page = await reader.read({ task_id, limit, ...(state ? { position: state.position } : {}) });
      return { status: QueryStatus.Ok, data: { items: page.items, through_record_seq: page.through_record_seq, through_record_hash: page.through_record_hash,
        next_cursor: page.next_position === null ? null : this.cursor.write(principal, task_id, capture, page.next_position) } };
    } catch (cause) {
      if (cause instanceof TaskLogCursorError) return { status: QueryStatus.Rejected,
        error: { code: ApiErrorCode.InvalidRequest, message: "任务日志游标无效或已失效，请重新开始查询。", details: null } };
      return { status: QueryStatus.Rejected, error: { code: ApiErrorCode.StorageUnavailable, message: "权威任务日志读取失败。",
        details: cause instanceof JournalReadFailure ? { phase: cause.detail.phase, code: cause.detail.code } : null } };
    }
  }
  private snapshot(capture: TaskLogCapture): TaskLogSnapshot {
    return { ranges: [...this.options.closed_ranges, { ...this.options.active_range, byte_length: capture.durable_offset,
      last_record_seq: capture.through_record_seq, last_record_hash: capture.through_record_hash }],
    through: { record_seq: capture.through_record_seq, record_hash: capture.through_record_hash } };
  }
}
