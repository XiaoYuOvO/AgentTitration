import { RequestStatus } from "../../contracts/src/runtime.js";
import { resolve } from "node:path";
import { TaskStatus } from "../../contracts/src/task-state.js";
import { ClientResultKind, ClientWriteOutcome } from "./infrastructure/client/http-client.js";

const object = (v: unknown): Record<string, unknown> => v !== null && typeof v === "object" ? v as Record<string, unknown> : {};
export function receiptFollowup(value: unknown, runtime: string): string | undefined {
  const result = object(value), data = object(object(result.value).data), correlation = object(result.correlation);
  const registered = data.request_registered === true;
  const failed = registered && data.status === RequestStatus.Failed;
  const unknown = registered && data.status === RequestStatus.Unknown || result.write_outcome === ClientWriteOutcome.Uncertain;
  if (!failed && !unknown && !(registered && data.task_id)) return;
  const request = data.request_id ?? correlation.request_id, purpose = data.purpose ?? correlation.purpose;
  const instance = data.service_instance_id ?? correlation.service_instance_id;
  if (!request || !purpose || !instance) return;
  const directory = "--runtime '" + resolve(runtime).replaceAll("'", "''") + "'";
  const state = failed ? "请求已失败" : unknown ? "送达或执行结果待核对" : "任务已登记";
  const lines = [`${state}。原实例 ${instance}，用途 ${purpose}，原请求 ${request}。`,
    `复查原请求  agent-titration request status ${directory} --purpose ${purpose} --request-id ${request}`];
  if (failed) lines.push(`查看原请求日志  agent-titration service logs ${directory} --service-instance-id ${instance} --request-id ${request}`);
  if (data.task_id) lines.push(`查看实验状态  agent-titration task status ${directory} --task-id ${data.task_id}`);
  return lines.join("\n");
}
export function cliBusinessExit(value: unknown, fallback: 0 | 1) {
  const result = object(value);
  if (result.kind === ClientResultKind.Failure && result.write_outcome === ClientWriteOutcome.Uncertain) return 2;
  const data = object(object(result.value).data);
  if (data.request_registered === true) {
    if (data.status === RequestStatus.Unknown) return 2;
    if (data.status === RequestStatus.Failed) return 1;
    if (!result.code && !result.shutdown_release && (data.status === RequestStatus.Accepted || data.status === RequestStatus.Running)) return 0;
  }
  if (data.task_id && (data.status === TaskStatus.Failed || data.status === TaskStatus.Cancelled || data.status === TaskStatus.Interrupted)) return 1;
  return fallback;
}
