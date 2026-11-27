import { ClientFailureCode } from "../../shared-service/src/infrastructure/client/failure-code.js";

export const connectionMessages = {
  zh: { invalidReply: "服务响应未通过格式校验。请核对共享服务与 DSH 插件的构建版本，重新载入插件并连接原运行目录。",
    reconnectReply: "服务实例或发现记录已变化。请重建与原运行目录的连接，并按原请求号核对任务。" },
  en: { invalidReply: "The response failed validation. Check the service and DSH plugin builds, reload the plugin and reconnect to the original runtime.",
    reconnectReply: "The service instance or discovery record changed. Reconnect to the original runtime and look up the original request." },
} as const;
export function connectionRemedy(value: unknown) {
  if (value === ClientFailureCode.InvalidResponse) return "invalidReply";
  if (value === ClientFailureCode.DiscoveryChanged || value === ClientFailureCode.InstanceMismatch) return "reconnectReply";
}
