# 显式只读服务 API

runReadOnlyService 提供显式只读诊断。CLI 的 service run 使用[恢复后的等待服务](<wait-service-run.md>)。两个入口共用[公共生命周期](<../../src/infrastructure/runtime/run-read-only-service.ts>)，遵守[独立启动规格](<../spec/runtime-directory.md#m1-独立启动>)。

## 校验与状态

只读启动类先读取有效凭据，再调用 inspectInitializedRuntime。配置、引用、模拟快照和原日志全部通过时，startup_blocked 为 writable_recovery_unavailable。校验失败时，原因为 runtime_validation_failed。凭据无效时拒绝监听和发布。

状态保持 startup_status=read_only、storage_status=read_only、device_ready=false。storage_epoch=1 表示本次只读上下文。全部业务能力位关闭。只读应用拒绝提交且不登记请求。

该 API 使用追加会话管理发现入口，权威日志保持只读。应用不构造任务驱动或设备连接。旧目录缺少发布子目录时，API 保持目录原值。

## 生命周期

调用方通过 AbortSignal 请求停止。服务关闭 HTTP，撤销本实例发现，排空文件会话，最后释放目录独占权。会话未排空时保留登记和原故障。

可复用 API 返回结果，由调用方管理进程。CLI 的恢复入口沿用同一清理规则，并在文件会话失效时通过整个进程退出释放资源。

## 验证入口

[启动故障验证](<../../tests/service/runtime-startup-fault.test.ts>)检查原读取故障、独立排空故障及目录保留。[真实 CLI 验证](<../../tests/service/service-run.windows.test.ts>)检查共用生命周期的目录竞争、认证诊断、发现发布与清理。默认恢复入口的等待与重启验证见[等待服务](<wait-service-run.md>)。
