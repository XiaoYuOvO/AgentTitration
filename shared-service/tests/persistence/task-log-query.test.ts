import { describe, expect, it } from "vitest";
import { JournalEventType } from "../../../contracts/src/journal-schema.js";
import { TaskLogEntrySchema } from "../../../contracts/src/task-log.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { TaskLogReader } from "../../src/infrastructure/persistence/task-log-reader.js";
import { DEFAULT_TASK_LOG_LIMITS } from "../../src/infrastructure/persistence/task-log-types.js";
import { taskLogFixture as setup, taskLogFault } from "../fixtures/task-log.js";

const validEntry = createValidator(TaskLogEntrySchema);
describe("任务权威记录有界分页", () => {
  it("跨段逐页读取，恢复记录按任务替换关联且不重复事件", async () => {
    const env = setup(), reader = new TaskLogReader(env.files, env.snapshot), first = await reader.read({ task_id: env.task_id, limit: 1 });
    expect(first.items.map(entry => entry.record_seq)).toEqual([1]); expect(first.next_position?.range_index).toBe(1);
    const last = await reader.read({ task_id: env.task_id, limit: 1, position: first.next_position! });
    expect(last.items.map(entry => entry.event_type)).toEqual([JournalEventType.RecoveryCommitted]); expect(last.next_position).toBeNull();
    expect(last).toMatchObject({ through_record_seq: 3, through_record_hash: env.third.record.record_hash });
    const other = await reader.read({ task_id: env.other_id }); expect(other.items.map(entry => entry.record_seq)).toEqual([2, 3]);
    expect([...first.items, ...last.items, ...other.items].every(entry => validEntry(entry).valid)).toBe(true);
    expect(last.items[0]?.correlation.task_id).toBeUndefined(); expect(last.items[0]?.task_id).toBe(env.task_id);
    expect(last.items[0]).not.toHaveProperty("payload"); expect(Object.isFrozen(last.items[0])).toBe(true);
    expect(env.files.opened).toBe(env.files.closed); expect(env.files.handles.size).toBe(0);
  });
  it("扫描条数预算允许空页，继续后仍取得原记录", async () => {
    const env = setup(), reader = new TaskLogReader(env.files, env.snapshot, { ...DEFAULT_TASK_LOG_LIMITS, scan_records: 1 });
    const first = await reader.read({ task_id: env.task_id }), empty = await reader.read({ task_id: env.task_id, position: first.next_position! });
    expect(empty.items).toEqual([]); expect(empty.next_position?.previous.record_seq).toBe(2);
    const last = await reader.read({ task_id: env.task_id, position: empty.next_position! });
    expect(last.items.map(entry => entry.record_seq)).toEqual([3]); expect(last.next_position).toBeNull();
  });
  it("字节预算保留未消费完整行，下一页接续大恢复记录", async () => {
    const env = setup(), max_line_bytes = env.third.bytes.length; env.files.chunkCap = 65536;
    const reader = new TaskLogReader(env.files, env.snapshot, { ...DEFAULT_TASK_LOG_LIMITS, max_line_bytes, scan_bytes: max_line_bytes });
    const first = await reader.read({ task_id: env.task_id }); expect(first.items.map(entry => entry.record_seq)).toEqual([1]);
    expect(first.next_position?.previous.record_seq).toBe(2);
    const last = await reader.read({ task_id: env.task_id, position: first.next_position! });
    expect(last.items.map(entry => entry.record_seq)).toEqual([3]); expect(last.next_position).toBeNull();
  });
  it("捕获边界之后的完整或不完整字节均不可见", async () => {
    const env = setup(); env.files.chunkCap = 65536;
    env.files.data["active.jsonl"] = Buffer.concat([env.files.data["active.jsonl"]!, env.third.bytes, Buffer.from("未刷盘尾部")]);
    const page = await new TaskLogReader(env.files, env.snapshot).read({ task_id: env.task_id });
    expect(page.items.map(entry => entry.record_seq)).toEqual([1, 3]); expect(page.next_position).toBeNull();
    for (const read of env.files.reads) {
      const range = env.snapshot.ranges.find(entry => entry.path === read.path)!; expect(read.offset + read.max_bytes).toBeLessThanOrEqual(range.byte_length);
    }
  });
  it("摘要未更新时仍读取完整记录并关闭句柄", async () => {
    const env = setup(); env.files.data["first.jsonl"] = Buffer.from(env.files.data["first.jsonl"]!.toString("utf8").replace("中文", "错文"));
    const page = await new TaskLogReader(env.files, env.snapshot).read({ task_id: env.task_id });
    expect(page.items.map(entry => entry.record_seq)).toEqual([1, 3]);
    expect(env.files.closed).toBe(env.files.opened); expect(env.files.handles.size).toBe(0);
  });
  it("读取失败保留原故障及关闭失败依据", async () => {
    const env = setup(); env.files.readFault = taskLogFault; env.files.closeFault = { ...taskLogFault, operation: "close", phase: "close" };
    await expect(new TaskLogReader(env.files, env.snapshot).read({ task_id: env.task_id })).rejects.toMatchObject({ detail: {
      phase: "read", code: "read_failed", platform_fault: taskLogFault, close_fault: env.files.closeFault } });
    expect(env.files.closed).toBe(1);
  });
});
