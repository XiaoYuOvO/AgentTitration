import { ApiErrorCode } from "../../contracts/src/runtime.js";
import { RuntimeServiceCode } from "../../contracts/src/runtime-service.js";
import { DiagnosticView } from "../../contracts/src/storage-fault-diagnostics.js";
import { storageEvidenceText, storageFaultText, storageZh } from "../../contracts/src/storage-evidence-display.js";
import { RuntimeFailureKind } from "../../contracts/src/runtime-failures.js";
import { IncidentKind, ManagementDiagnosticsResponseSchema, type ManagementDiagnostics } from "../../contracts/src/management-incidents.js";
import { ClientResultKind, HttpMethod } from "./infrastructure/client/http-client.js";
import { createLocalServiceClient } from "./infrastructure/client/local-service-client.js";

const credential = "核对当前用途的凭据状态和服务实例。", request = "按当前请求格式校对参数并重做预检。",
  version = "刷新对象版本和实例，按原请求号核对处理结果。", storage = "核对运行目录权限与存储故障，再查询最后落盘边界。";
const advice = {
  [ApiErrorCode.AuthRequired]: credential, [ApiErrorCode.AuthInvalid]: credential, [ApiErrorCode.PermissionDenied]: credential,
  [ApiErrorCode.NotFound]: "核对命令和服务版本。", [ApiErrorCode.TaskNotFound]: "核对任务号与服务实例。",
  [ApiErrorCode.RequestNotFound]: "核对原请求号、登记用途与服务实例。", [ApiErrorCode.InstanceMismatch]: version,
  [ApiErrorCode.RequestConflict]: version, [ApiErrorCode.ExperimentBusy]: "查看当前占用设备的任务。",
  [ApiErrorCode.PreconditionFailed]: "刷新操作对象，在预检或待处置事项中核对前置条件。",
  [ApiErrorCode.TaskStateConflict]: version, [ApiErrorCode.TaskVersionConflict]: version,
  [ApiErrorCode.InvalidRequest]: request, [ApiErrorCode.InvalidJson]: request, [ApiErrorCode.InvalidPlan]: request,
  [ApiErrorCode.ValidationFailed]: request, [ApiErrorCode.UnsupportedMode]: "核对运行目录和设备模式。",
  [ApiErrorCode.UnsupportedAction]: "核对服务公开的动作能力。", [ApiErrorCode.ResourceLimit]: "核对当前在途请求与资源配额。",
  [ApiErrorCode.StorageUnavailable]: storage, [ApiErrorCode.PersistenceUnavailable]: storage,
  [ApiErrorCode.DeviceNotReady]: "查看设备状态、归零和校准待处置事项。", [ApiErrorCode.InvalidConfiguration]: "核对当前配置和服务启动输出。",
  [ApiErrorCode.RequestTooLarge]: "缩小请求正文或按接口限额分批提交。", [ApiErrorCode.InternalError]: "按时间和请求号核对服务进程的错误输出。",
} satisfies Record<ApiErrorCode, string>;
const startup = {
  [RuntimeServiceCode.Ok]: "", [RuntimeServiceCode.UnsupportedPlatform]: "使用受支持的 x64 Windows 运行目录。",
  [RuntimeServiceCode.Occupied]: "核对现有服务及其目录锁。", [RuntimeServiceCode.DirectoryUnavailable]: "检查本机运行目录和访问权限。",
  [RuntimeServiceCode.CredentialsUnavailable]: credential, [RuntimeServiceCode.FileSessionFailed]: storage,
  [RuntimeServiceCode.ListenFailed]: "核对本地 HTTP 监听与服务启动输出。", [RuntimeServiceCode.DeviceOccupied]: "核对 Pico 是否被其他服务或维护工具占用。",
  [RuntimeServiceCode.DeviceAccessDenied]: "检查串口访问权限。", [RuntimeServiceCode.DevicePlatformError]: "检查 USB 枚举、驱动与 Pico 连接。",
  [RuntimeServiceCode.PublicationFailed]: "核对服务发现目录权限和遗留实例。",
  [RuntimeServiceCode.StartupFailed]: "核对本次 service run 的结构化失败、标准错误与恢复状态。",
  [RuntimeServiceCode.CleanupFailed]: "核对残留的进程、目录锁及清理错误。",
} satisfies Record<RuntimeServiceCode, string>;
const runtimeAdvice = {
  [RuntimeFailureKind.PicoResult]: "用 service logs 按该 Pico 原号核对发送、登记和直接终态。",
  [RuntimeFailureKind.DeviceMonitor]: "查看设备连接与最新状态，再到校准处置页核对。",
  [RuntimeFailureKind.TaskDriver]: "用 task status 和 task logs 按该任务号核对未完成步骤。",
} satisfies Record<RuntimeFailureKind, string>;

export function formatManagementDiagnostics(snapshot: ManagementDiagnostics) {
  const out = [`补充诊断 · 采集于 ${snapshot.saved_at} · 近期事件 ${snapshot.incidents.length} 条，已淘汰 ${snapshot.dropped} 条`];
  if (snapshot.service_instance_id) out.push(`采集实例 ${snapshot.service_instance_id}`);
  if (snapshot.snapshot_problem) out.push(`最近一次补充诊断快照保存失败 (${snapshot.snapshot_problem})。本次在线视图仍含内存记录，请核对 diagnostics 目录权限、可用空间与文件占用。`);
  for (const item of snapshot.incidents) {
    const text = item.kind === IncidentKind.Startup ? [`服务启动 ${item.code}`, item.recovery && `恢复 ${item.recovery.phase}/${item.recovery.code}`, startup[item.code]] :
      [`HTTP ${item.status}`, item.route, item.code, item.request_id && "请求 " + item.request_id, advice[item.code]];
    out.push([item.at, item.service_instance_id, ...text].filter(Boolean).join(" · "));
  }
  const state = snapshot.storage;
  for (const failure of snapshot.runtime_failures ?? []) {
    out.push([failure.kind, "task_id" in failure && `任务 ${failure.task_id}`, "pico_id" in failure && `Pico #${failure.pico_id}`,
      `首次 ${failure.first_at} ${failure.first_code}`, `最近 ${failure.last_at} ${failure.last_code}`, `共 ${failure.count} 次`, runtimeAdvice[failure.kind]].filter(Boolean).join(" · "));
  }
  if (state?.view === DiagnosticView.Records) {
    out.push(`未落盘设备证据 ${state.unpersisted_records} 条，已丢弃 ${state.dropped_records} 条。`);
    if (state.fault) out.push(storageFaultText(state.fault, key => storageZh[key]), storage);
    if (state.records.length) out.push(storageZh.storageReconcile);
    for (const row of state.records) out.push(storageZh.undurableEvidence + " · " + storageEvidenceText(row, key => storageZh[key]));
  }
  return out.join("\n");
}
export async function serviceDiagnostics(runtime: string, options: ReadonlyMap<string, string>): Promise<string> {
  const format = options.get("format") ?? "text";
  if (!["text", "json"].includes(format)) throw new Error("补充诊断支持 text 或 json 格式。");
  let snapshot: ManagementDiagnostics | null;
  if (options.get("offline") === "true") {
    const { withStoppedRuntime } = await import("./infrastructure/runtime/offline-timeline.js");
    const { savedManagementDiagnostics } = await import("./infrastructure/runtime/management-diagnostics.js");
    snapshot = await withStoppedRuntime(runtime, savedManagementDiagnostics);
  } else {
    const { client } = await createLocalServiceClient(runtime);
    const result = await client.request({ method: HttpMethod.Get, path: "/diagnostics/incidents", response_schema: ManagementDiagnosticsResponseSchema, timeout_ms: 30000 });
    if (result.kind !== ClientResultKind.Response) throw new Error(result.code);
    if (!result.value.data) throw new Error(result.value.error?.message ?? "补充诊断不可用。");
    snapshot = result.value.data;
  }
  if (format === "json") return JSON.stringify(snapshot);
  return snapshot ? formatManagementDiagnostics(snapshot) : "本目录尚未保存补充诊断。启动过程中无法打开可写会话时，请查看该次 service run 输出。";
}
