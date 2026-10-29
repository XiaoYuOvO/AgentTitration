# 错误码与开放边界实现

本实现对应[错误边界规格](<../spec/error-code-boundaries.md>)。固定内部产生点使用原生枚举，多个有限来源使用联合类型。公共汇总保留既有开放范围和对象结构。

## 设备与模拟

[设备错误模块](<../../src/infrastructure/device/at1-error-codes.ts>)定义端口本地码、登记码和事件码。[设备端口](<../../src/infrastructure/device/at1-device-port.ts>)的 reject 只接实际拒绝子集；帧处理器 fail 只接协议错误。loseSync、票据冻结与传输观测仍接收外部传输码。

[模拟传输](<../../src/infrastructure/simulation/simulated-byte-transport.ts>)分别约束全部失败码、关闭码和消息校验码。[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)约束拒绝、失步、事件、结果与故障成员。协议模板和独立格式测试保留文本依据。

## 平台与持久化

[平台内部错误类型](<../../src/infrastructure/platform/native-file-errors.ts>)提供 Win32 操作、NT 故障操作、文件后端方法和平台兜底码。[会话故障工厂](<../../src/infrastructure/platform/read-session-protocol.ts>)接收 ReadSessionErrorCode，泛型保证 operation 与 phase 保持同一成员。路径异常进入会话域前显式映射。

Worker 故障 Schema 继续接收开放 PlatformFault，承接原生写入故障。Win32 数字、NTSTATUS、DOS 码与原异常消息保持原值。NT 失效 reason 继续保存复合诊断。

[候选文件校验](<../../src/infrastructure/persistence/file-verification.ts>)定义 17 个阶段。校验结果只接 open、read、verify、close。[发布协调](<../../src/infrastructure/persistence/candidate-file.ts>)通过完整静态表转换发布前后阶段。关闭异常合成平台故障时使用平台拥有的 FilePortThrew。

[日志写入器](<../../src/infrastructure/persistence/journal-writer.ts>)使用本地 4 码枚举和 3 阶段枚举。内部缓存及 status 返回 JournalWriterFault，保留精确阶段。候选错误和日志故障的 code 继续透传平台码。

## 任务与客户端

[本地任务运行器](<../../src/application/tasks/local-task-runner.ts>)分别约束拒绝码与阻塞码。拒绝码联合运行器、转换域和提交拒绝域；底层 StorageFault 保存在独立 fault 中。

[UV 执行器](<../../src/application/tasks/uv-task-executor.ts>)按 Rejected、Blocked 分别约束码。预留与结算转换错误仍进入各自原分支。[任务驱动](<../../src/application/service-task-drivers.ts>)和[服务阻塞表](<../../src/application/service-application.ts>)继续保留有限失败联合，公共 TaskView 字符串保持开放。

API 辅助函数接收 ApiErrorCode，服务应用另接 ServicePreparationErrorCode。[CLI](<../../src/cli.ts>)使用 CliError；[本地客户端异常](<../../src/infrastructure/client/local-service-client.ts>)只接客户端与发现码。输出 JSON 和未知异常的 CLIENT_ERROR 分类保持原样。

UV 预检的 INVALID_STATE、INVALID_IDENTITY、INVALID_FACT 继续返回 HTTP 500，PRECONDITION_FAILED 继续返回 409。公开分类调整属于后续议题。

## 自动检查与验证

[错误边界检查](<../../../scripts/error-boundary-lint.mjs>)由 npm run lint 调用。规则检查错误声明、有限返回、阻塞表值及 Schema 的最终属性集。类型别名和 Schema 组合分别核对新声明的开放许可。

调用参数通过已解析签名识别。常量对象成员、导入常量、条件和空值回退中的固定裸码也进入检查。结构化请求、操作回调和通用 JSON 与标量错误类别分别识别。

[开放允许清单](<../../../scripts/open-error-boundaries.mjs>)按文件和声明名称保存原因。code 的开放许可允许透传，仍拒绝本地固定裸码。诊断 reason 的许可允许原始文本。[规则测试](<../../../tests/tooling/error-boundaries.test.ts>)同时覆盖放宽违规与合法开放场景。

关键回归覆盖以下调用路径：

- [设备扩展码透传](<../../tests/device/at1-error-boundaries.test.ts>)、[模拟传输](<../../tests/simulation/simulated-byte-transport.test.ts>)与[协议字节](<../../tests/simulation/simulated-pico.test.ts>)。
- [会话工厂及开放 Schema](<../../tests/platform/read-session-protocol.test.ts>)、[候选阶段映射](<../../tests/persistence/candidate-file.test.ts>)与真实 Worker 读写会话。
- 本地任务的转换拒绝、提交拒绝和存储冻结，以及真实 UV 预留与结算。
- [公开 HTTP 错误分类](<../../tests/service/error-boundaries.test.ts>)与[HTTP 客户端扩展码](<../../tests/cli/http-client.test.ts>)。

真实 UV 和 HTTP/CLI 夹具使用 3 秒心跳期限及 500 ms PING。此类测试宜与类型检查、lint 分开并串行运行。并行负载可能触发保活失败；串行验证通过不代表夹具能承受任意调度延迟。
