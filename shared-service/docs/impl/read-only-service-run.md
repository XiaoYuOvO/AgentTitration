# 只读独立服务启动

runReadOnlyService 提供显式只读诊断入口。该 API 与 CLI 的恢复启动共享生命周期，遵守[独立启动规格](<../spec/runtime-directory.md#m1-独立启动>)。

## 启动装配

[ReadOnlyRuntime](<../../src/infrastructure/runtime/run-read-only-service.ts>)先取得目录独占权，再启动真实文件 Worker。装配通过受控文件端口读取凭据，并复用[已有目录校验](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)。

配置、引用、模拟快照和已发布日志通过校验后，状态原因采用 writable_recovery_unavailable。校验失败时，状态原因采用 runtime_validation_failed。凭据不可用时，服务拒绝监听和发布。

[HTTP 工厂](<../../src/service/m1-http-service.ts>)绑定 127.0.0.1 与系统分配端口。装配先验证并[退役旧发现](<stale-discovery-retirement.md>)，再由[发现生命周期](<discovery-publication.md>)发布实际地址。无效或目录身份不符的旧入口保持原值，本次启动失败。

## 状态与操作

[服务状态模型](<../../../contracts/src/service-requests.ts>)增加可选 startup_blocked，使用闭合枚举。独立进程保存 read_only 状态，设备就绪为 false。storage_epoch=1 只用于本次只读校验上下文。

[只读应用](<../../src/application/read-only-service-application.ts>)拒绝业务查询和提交。提交先核对主体和实例，再返回 STORAGE_UNAVAILABLE，且不登记请求。全部 4 个操作能力位关闭。supported_plans 列出全等待和单 UV。

启动不构造日志写入器、任务驱动或设备连接。可写恢复继续依赖[新活动段与恢复门禁](<recovery-handoff.md#写入门禁>)。

## 退出与故障

[CLI](<../../src/cli.ts>)在启动前登记 SIGINT 和 SIGTERM。收到信号后，装配按以下顺序清理：

1. 关闭 HTTP 服务。
2. 撤销本实例发现入口。
3. 排空文件会话。
4. 释放目录独占权。

目录获取故障和凭据读取故障保存在内部诊断。清理故障独立叠加，保留首个启动代码。会话未排空时，装配拒绝释放目录独占权。

可复用 API 只返回结果。可执行 CLI 在写完失败 JSON 后结束进程，操作系统回收保留资源。正常退出等待资源排空，再返回 stopped/ok。

```powershell
node dist/shared-service/src/cli.js service run --runtime "<运行目录>"
```

服务运行期间，可在另一终端查询状态：

```powershell
node dist/shared-service/src/cli.js service status --runtime "<运行目录>"
```

前台终端用 Ctrl+C 请求正常退出。管理 service stop 和可写恢复仍待接入。

## 验证入口

[真实 CLI 测试](<../../tests/service/service-run.windows.test.ts>)覆盖认证状态、只读拒绝、目录竞争、退出撤销和重启。配置及日志损坏开放诊断，无效凭据拒绝启动。已有运行文件保持原值。

[故障诊断测试](<../../tests/service/runtime-startup-fault.test.ts>)检查首个读取故障和独立排空故障，并确认排空失败时拒绝释放目录。

[终端测试包装器](<../../tests/fixtures/service-run-child.mjs>)在独立进程触发 Node 信号事件。[失败夹具](<../../tests/fixtures/service-run-failure.mjs>)包装真实文件会话，注入读取与排空失败。真实 Worker 继续存活，用于验证可执行入口能结束失败进程。

第 2 轮关键验证共 4 个文件、10 项测试通过，包含既有初始化与 HTTP/CLI 回归。类型检查、构建和 81 份公共 Schema 生成通过。lint 为 0 条错误、40 条存量警告。独立审查问题均已修复，复核未发现必改项。
