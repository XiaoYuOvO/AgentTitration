export const openErrorBoundaries = {
  "contracts/src/runtime.ts": {
    "ApiError.code": "公共响应接收扩展服务错误码。",
    "ApiErrorSchema.code": "公共响应 Schema 接收扩展服务错误码。",
  },
  "contracts/src/device-results.ts": {
    "ResultHead.reason": "接收协议扩展原因标识。",
    "OriginalData.reason": "保留原段协议原因。",
    "SystemState.fault_code": "接收设备扩展故障标识。",
    "ResourceState.fault_code": "接收设备扩展故障标识。",
    "NativeResult.reason": "拒绝结果保留协议原始原因。",
    "MemberResult.reason": "并行成员保留协议扩展原因。",
    "OrdinarySnapshot.reason": "普通操作快照保留协议扩展原因。",
  },
  "contracts/src/device-observation.ts": {
    "head.reason": "结果头接收协议扩展原因。",
    "system.fault_code": "系统观测接收设备扩展故障。",
    "resource.fault_code": "资源观测接收设备扩展故障。",
    "terminalResult.reason": "拒绝结果保留协议原始原因。",
    "M1CapabilityResultSchema.reason": "CAPS 结果头接收 AT1 协议扩展原因，沿用 ResultHead 边界。",
    "M1IdleHaltResultSchema.reason": "无活动 HALT 结果头接收 AT1 扩展原因，沿用 ResultHead 边界。",
    "M1ValveResultSchema.reason": "VALVE 结果头接收 AT1 扩展原因，沿用 ResultHead 边界。",
    "M1DeviceObservationSchema.code": "保存传输原始诊断。",
  },
  "contracts/src/validation.ts": {
    "SchemaIssue.code": "汇总 Ajv keyword 与多个业务校验域。",
  },
  "contracts/src/journal.ts": {
    "StorageFault.code": "透传文件端口错误码。",
    "StorageFault.phase": "公共载体允许其他存储后端的阶段。",
    "DeviceObservation.code": "保存传输端口原始诊断。",
    "WriteResult.code": "写入结果含开放存储故障。",
    "WriteResult.phase": "写入结果含各后端故障阶段。",
    "CommitResult.code": "提交结果透传写入故障。",
    "CommitResult.phase": "提交结果透传写入故障阶段。",
    "SavedDeviceObservationResult.code": "观测保存失败透传存储故障。",
    "SavedDeviceObservationResult.phase": "观测保存失败保留后端故障阶段。",
  },
  "shared-service/src/ports/device.ts": {
    "ByteWriteResult.code": "由外部字节传输实现提供。",
    "ByteTransport.onClose.listener.code": "由外部字节传输实现提供。",
    "WireFrame.code": "原始 AT1 帧保留扩展标识。",
    "TransportUncertainty.code": "汇总设备内部与外部传输错误。",
    "SynchronizeResult.code": "汇总同步检查与外部传输错误。",
    "DeviceTerminal.code": "终态联合包含传输不确定性原因。",
  },
  "shared-service/src/ports/platform.ts": {
    "PlatformFault.code": "聚合平台实现的稳定故障码。",
    "PlatformFault.operation": "聚合不同文件后端的操作。",
    "PlatformFault.phase": "聚合不同文件后端的故障步骤。",
    "ProcessPort.launchDetached.code": "启动端口尚无已确认的稳定分类。",
  },
  "shared-service/src/infrastructure/device/at1-device-port.ts": {
    "At1DevicePort.constructor.code": "接收 ByteTransport.onClose 原始码。",
    "At1DevicePort.loseSync.code": "汇总内部与外部传输错误。",
    "At1DevicePort.transportObservation.code": "记录外部传输原始诊断。",
  },
  "shared-service/src/infrastructure/device/journal-device-policy.ts": {
    "Failure.code": "发送策略透传存储故障码。",
    "Failure.phase": "发送策略保留存储后端故障阶段。",
    "SavedObservationResult.code": "事实保存结果联合含存储故障。",
    "SavedObservationResult.phase": "事实保存结果保留存储故障阶段。",
  },
  "shared-service/src/infrastructure/device/device-ticket-state.ts": {
    "DeviceTicketState.freeze.code": "冻结原因同时接收外部传输错误。",
  },
  "shared-service/src/infrastructure/simulation/simulated-byte-transport.ts": {
    "createSimulatedByteTransport.closeListeners.code": "监听器遵守开放 ByteTransport 端口。",
  },
  "shared-service/src/infrastructure/platform/read-session-protocol.ts": {
    "FaultSchema.code": "Worker 故障同时接收原生写入错误。",
    "FaultSchema.operation": "Worker 故障聚合平台操作。",
    "FaultSchema.phase": "Worker 故障聚合平台故障步骤。",
  },
  "shared-service/src/infrastructure/platform/nt-relative-file.ts": {
    "NtRelativeOpenResult.reason": "保留原异常及清理失败的复合诊断。",
    "Invalidated.reason": "失效结果别名保留复合诊断。",
    "createNtRelativeFileApi.invalidate.reason": "构造原异常及清理失败的复合诊断。",
  },
  "shared-service/src/infrastructure/platform/nt-publication-file.ts": {
    "NtPublicationResult.reason": "保存原始发布和内存释放异常。",
    "Invalidated.reason": "失效结果别名保留发布诊断。",
    "createNtPublicationApi.invalidate.reason": "构造包含原始异常的发布诊断。",
  },
  "shared-service/src/infrastructure/persistence/file-verification.ts": {
    "CandidateError.code": "汇总候选域与平台透传错误。",
    "CandidateVerificationError.code": "验证错误保留平台透传码。",
    "candidateError.code": "同一工厂同时接收本地码和平台错误码。",
  },
  "shared-service/src/infrastructure/persistence/journal-writer.ts": {
    "JournalWriter.fail.code": "追加和刷盘错误原码进入存储故障。",
    "JournalWriterFault.code": "本地故障类型保留平台透传码。",
  },
};
