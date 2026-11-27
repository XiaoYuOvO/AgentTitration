import { createValidator } from "../../contracts/src/validation.js";
import { Timestamp, Uuid } from "../../contracts/src/common.js";
import { ObservationKind } from "../../contracts/src/journal.js";
import { NativeOperation } from "../../contracts/src/device.js";
import { JournalEventType } from "../../contracts/src/journal-schema.js";
import { DiagnosticTimelineResponseSchema, type DiagnosticTimelineRow } from "../../contracts/src/diagnostic-timeline.js";
import { ClientResultKind, HttpMethod } from "./infrastructure/client/http-client.js";
import { createLocalServiceClient } from "./infrastructure/client/local-service-client.js";

export enum TimelineFormat { Text = "text", Json = "json", Jsonl = "jsonl" }
type Group = DiagnosticTimelineRow & { count: number; last_seq: number; last_at: string; spans_generations?: boolean };
type Boundary = { through_record_seq: number; through_record_hash: string; first_available_seq: number; incomplete_tail?: boolean };
const validId = createValidator(Uuid), validTimestamp = createValidator(Timestamp);
const keys = { "request-id": "request_id", "task-id": "task_id", "device-id": "device_id", generation: "generation", "service-instance-id": "service_instance_id" } as const;
function date(value: string | undefined): number | undefined {
  if (!value) return;
  if (!validTimestamp(value).valid) throw new Error("请使用含时区的 ISO 时间。");
  return Date.parse(value);
}
export class TimelineSelection {
  private readonly ids = new Map<keyof DiagnosticTimelineRow, string>();
  private readonly targets = new Set<string>();
  private readonly operations = new Map<string, { operation: string; target_id?: number }>();
  private readonly repeats = new Map<string, Group>();
  readonly rows: Group[] = [];
  private readonly start: number | undefined;
  private readonly end: number | undefined;
  private readonly pico: number | undefined;
  readonly limit: number;
  readonly format: TimelineFormat;
  truncated = false;
  constructor(options: ReadonlyMap<string, string>) {
    for (const [arg, key] of Object.entries(keys)) {
      const value = options.get(arg);
      if (value !== undefined) {
        if (!validId(value).valid) throw new Error(`--${arg} 需要 UUID。`);
        this.ids.set(key, value.toLowerCase());
      }
    }
    this.start = date(options.get("from")); this.end = date(options.get("to"));
    if (this.start !== undefined && this.end !== undefined && this.start > this.end) throw new Error("起始时间晚于结束时间。");
    this.pico = options.has("pico-id") ? Number(options.get("pico-id")) : undefined;
    this.limit = Number(options.get("limit") ?? 100);
    if (!Number.isSafeInteger(this.limit) || this.limit < 1 || this.limit > 10000 || (this.pico !== undefined && (!Number.isSafeInteger(this.pico) || this.pico < 1))) throw new Error("条数应在 1..10000，Pico 原号须为正整数。");
    const format = options.get("format") ?? TimelineFormat.Text;
    const selected = Object.values(TimelineFormat).find(f => f === format);
    if (!selected) throw new Error("输出格式支持 text、json、jsonl。");
    this.format = selected;
  }
  private related(row: DiagnosticTimelineRow, scope: string, own: string) {
    const selectedRequest = this.ids.get("request_id");
    if (selectedRequest && row.event_type === JournalEventType.SendIntent && row.pico_id) {
      const target = scope + row.pico_id;
      if (row.request_id === selectedRequest) this.targets.add(target);
      else this.targets.delete(target);
    }
    if (row.operation && row.event_type === JournalEventType.SendIntent)
      this.operations.set(own, { operation: row.operation, ...(row.target_id && { target_id: row.target_id }) });
    const bound = this.operations.get(own);
    if (row.stage === ObservationKind.Terminal) this.operations.delete(own);
    const target = row.target_id ?? bound?.target_id;
    const referenced = [row.pico_id, target, row.active_id, row.last_terminal_id];
    const sameRequest = referenced.some(value => value && this.targets.has(scope + value));
    for (const [key, value] of this.ids) {
      if (row[key] !== value && !(key === "request_id" && sameRequest)) return null;
    }
    if (this.pico !== undefined && !referenced.includes(this.pico)) return null;
    return { ...bound, ...row };
  }
  accept(input: DiagnosticTimelineRow) {
    const scope = input.service_instance_id + "/" + (input.device_id ?? "") + "/";
    const row = this.related(input, scope, scope + (input.generation ?? "") + "/" + input.pico_id);
    if (!row) return;
    const timestamp = Date.parse(row.recorded_at), target = row.target_id;
    if ((this.start !== undefined && timestamp < this.start) || (this.end !== undefined && timestamp > this.end)) return;
    const repeatedQuery = (row.operation === NativeOperation.Result && target) || row.last_terminal_id || row.active_id;
    const repeatKey = this.format === TimelineFormat.Text && repeatedQuery
      ? [scope, row.operation, target, row.active_id, row.last_terminal_id, row.event_type, row.stage, row.state_mode, row.outcome, row.reason].join("|") : null;
    const previous = repeatKey && this.repeats.get(repeatKey);
    if (previous) {
      previous.count++; previous.last_at = row.recorded_at; previous.last_seq = row.record_seq;
      if (previous.generation !== row.generation) previous.spans_generations = true;
      return;
    }
    if (this.rows.length >= this.limit) { this.truncated = true; return; }
    const group = { ...row, count: 1, last_seq: row.record_seq, last_at: row.recorded_at };
    this.rows.push(group);
    if (repeatKey) this.repeats.set(repeatKey, group);
  }
}

const labels: Record<JournalEventType, string> = {
  [JournalEventType.SendIntent]: "准备发送", [JournalEventType.ProtocolRegistered]: "Pico 已登记", [JournalEventType.DeviceObservation]: "设备读回",
  [JournalEventType.DeviceStateCommitted]: "设备状态已记录", [JournalEventType.CalibrationReviewed]: "校准处置", [JournalEventType.FieldInitialized]: "现场初始化",
  [JournalEventType.SimulationInitialized]: "模拟初始化", [JournalEventType.TaskAccepted]: "任务已受理", [JournalEventType.TaskControlCommitted]: "任务状态已记录",
  [JournalEventType.LabDataCommitted]: "目录或库存已保存", [JournalEventType.ReconciliationCommitted]: "人工核对已记录",
  [JournalEventType.HeartbeatWindow]: "心跳窗口", [JournalEventType.HeartbeatFailure]: "心跳失败", [JournalEventType.FieldHandover]: "现场交接",
  [JournalEventType.SimulationLiquidReset]: "模拟液路已复位", [JournalEventType.TaskPositionRefreshed]: "已刷新任务位置",
  [JournalEventType.WaterLifecycleCommitted]: "加水进度", [JournalEventType.AddLifecycleCommitted]: "加液进度",
  [JournalEventType.DropwiseLifecycleCommitted]: "逐滴加液进度", [JournalEventType.TitrationLifecycleCommitted]: "滴定进度",
  [JournalEventType.StartupLifecycleCommitted]: "启动进度", [JournalEventType.ShakeLifecycleCommitted]: "振荡进度", [JournalEventType.EffectCommitted]: "已结算执行效果",
  [JournalEventType.VisionReadyObserved]: "视觉已就绪", [JournalEventType.VisionContextCommitted]: "视觉上下文已保存",
  [JournalEventType.VisionConclusionCommitted]: "视觉结论已保存", [JournalEventType.BudgetRevisionCommitted]: "预算已修订",
  [JournalEventType.LabDataPart]: "实验数据分片", [JournalEventType.LabDataSealed]: "实验数据已封存",
  [JournalEventType.LabDataExported]: "已导出实验数据", [JournalEventType.LabExportCommitted]: "导出已登记",
  [JournalEventType.VisionProjectCommitted]: "视觉项目已保存", [JournalEventType.VisionArtifactCommitted]: "视觉产物已保存",
  [JournalEventType.VisionResultCommitted]: "视觉结果已保存", [JournalEventType.RecoveryCommitted]: "恢复结果已登记",
  [JournalEventType.TailIsolated]: "日志残尾已隔离", [JournalEventType.SegmentPublished]: "日志段已发布",
  [JournalEventType.BaselinePublished]: "日志基线已发布", [JournalEventType.RetentionCommitted]: "日志保留策略已执行", [JournalEventType.MigrationCommitted]: "迁移已登记",
};
function formatTimeline(selection: TimelineSelection, boundary: Boundary) {
  const { rows, truncated } = selection;
  if (selection.format === TimelineFormat.Json) return JSON.stringify({ ...boundary, truncated, items: rows });
  if (selection.format === TimelineFormat.Jsonl) return [JSON.stringify({ ...boundary, truncated }), ...rows.map(row => JSON.stringify(row))].join("\n");
  const header = [`已持久化日志 · 可读序号 ${boundary.first_available_seq} 至 ${boundary.through_record_seq}`,
    boundary.first_available_seq > 1 && `更早的连续记录已按保留策略清理。`,
    boundary.incomplete_tail && "日志末行不完整，显示至最后已验证的完整记录。",
    "登记前拒绝、启动异常及未落盘设备证据可凭相同运行目录调用 service diagnostics，服务已停时加 --offline。"].filter(Boolean).join("\n");
  const lines = rows.map(row => [row.recorded_at, `[${row.record_seq}]`, labels[row.event_type] ?? row.event_type,
    row.operation, row.stage, row.outcome && row.outcome !== row.state_mode && `结果 ${row.outcome}`,
    row.state_mode && `板端状态 ${row.state_mode}`, row.reason && `原因 ${row.reason}`,
    row.pico_id && `Pico #${row.pico_id}`, row.target_id && `补查原号 #${row.target_id}`,
    row.active_id && `板端活动号 #${row.active_id}`, row.last_terminal_id && `板端最近终态号 #${row.last_terminal_id}`,
    row.request_id && `请求 ${row.request_id}`, row.task_id && `任务 ${row.task_id}`,
    row.generation && `代次 ${row.generation}`, row.device_id && `设备 ${row.device_id}`,
    row.count > 1 && `共 ${row.count} 次，最近 ${row.last_at} [${row.last_seq}]`,
    row.spans_generations && "跨通信代次，按板端关联号汇总"].filter(Boolean).join(" · "));
  return [header, ...lines, ...(rows.length ? [] : ["没有匹配记录。"]), ...(truncated ? ["达到输出条数上限，可按原号或时间缩小范围。"] : [])].join("\n");
}
export async function serviceTimeline(runtime: string, options: ReadonlyMap<string, string>) {
  const selection = new TimelineSelection(options);
  if (options.get("offline") === "true") {
    const { offlineTimeline } = await import("./infrastructure/runtime/offline-timeline.js");
    return formatTimeline(selection, await offlineTimeline(runtime, row => selection.accept(row)));
  }
  const context = await createLocalServiceClient(runtime);
  let cursor: string | null = null, boundary: Boundary;
  do {
    const path: string = "/diagnostics/timeline" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
    const response = await context.client.request({ method: HttpMethod.Get, path, response_schema: DiagnosticTimelineResponseSchema, timeout_ms: 30000 });
    if (response.kind !== ClientResultKind.Response) throw new Error(response.code);
    if (!response.value.data) throw new Error(response.value.error?.message ?? "无法读取运行日志。");
    const page = response.value.data;
    for (const record of page.items) selection.accept(record);
    boundary = page; cursor = page.next_cursor;
  } while (cursor);
  return formatTimeline(selection, { through_record_seq: boundary.through_record_seq, through_record_hash: boundary.through_record_hash,
    first_available_seq: boundary.first_available_seq });
}
