# M1-G1 验收核对

M1-G1 已通过：正式 CLI 和 MCP 均完成等待与单次添加，并通过客户端查询任务及权威日志。任务日志支持固定刷盘边界分页，重启后可重新读取旧记录，旧实例游标被拒绝。独立发布链继续核对库存、预算及设备状态。该结果满足[实施计划](<../spec/implementation-plan.md>)的 S2 和 A04 首次装配要求。

## 入口与权威记录

正式 CLI 通过 init 建立新临时运行目录，再通过 service run 启动独立服务。服务持有目录并装配真实文件 Worker、恢复写入器、认证 HTTP 和独立模拟 Pico。MCP SDK 客户端启动独立 stdio 进程，仅提供运行目录，由 mcp 用途凭据访问同一 HTTP 服务。

[恢复宿主](<../../shared-service/src/infrastructure/runtime/recovered-wait-application.ts>)在设备准备完成后发布 AllWait、SingleUv、SingleWater、SingleAdd 和[SingleShake](<../../shared-service/docs/impl/runtime-shake-service.md>)。后台使用原添加驱动与串行提交端口；查询取得已发布实体。服务退出并释放目录后，测试使用 PublishedJournalReader 读取完整发布链。

| 验收项 | 已核对结果 | 实现及验证入口 |
|---|---|---|
| CLI 等待 | 正式受理及完成；CLI 查询任务和原请求 | [真实 CLI 测试](<../../shared-service/tests/service/service-run.windows.test.ts>) |
| CLI 单次添加 | 100 步添加、前后清洗、请求去重；重启查询旧成功任务并再次添加 | [添加运行会话](<../../shared-service/docs/impl/runtime-add-service.md>) |
| MCP 等待与查询 | 工具同步等待成功；会话切换和服务重启后查询，旧实例写请求保持未重投 | [独立服务测试](<../../dsh/tests/mcp-runtime.windows.test.ts>) |
| MCP 单次添加 | 100 步添加、1 次前清洗及 1 次后清洗；同请求取得同任务，查询父 Done 和预算 | [MCP 独立服务验收](<../../dsh/docs/impl/mcp-runtime-acceptance.md>) |
| 权威记录留存 | 测试进程直接读完整发布链，核对任务、预算、库存、空针筒及安全高度 | [CLI 测试](<../../shared-service/tests/service/service-run.windows.test.ts>)、[MCP 测试](<../../dsh/tests/mcp-runtime.windows.test.ts>) |
| CLI/MCP 日志查询 | CLI task logs 与 MCP logs 详情均通过正式服务读取等待及添加记录，核对分页、序号、任务关联和重启重读，并拒绝旧游标 | [任务日志实现](<../../shared-service/docs/impl/task-log-query.md>)、[MCP 独立服务验收](<../../dsh/docs/impl/mcp-runtime-acceptance.md>) |
| 退出与恢复 | 客户端退出后任务继续；服务重启保留成功结果，将未完成等待置为 interrupted 并保留名额 | [MCP 恢复验收](<../../dsh/docs/impl/mcp-runtime-acceptance.md>) |

## 验证证据

客户端日志关键验证共 4 个文件、27 项通过：CLI 参数 17 项、MCP 输入 6 项、正式 CLI 定向 2 项、正式 MCP 定向 2 项。首轮全部通过；补齐 MCP 日志结果顶层 task_id 后，第 2 轮 MCP 的 8 项复验通过，CLI 代码未变，沿用首轮结果。两个运行文件其余 8 项和 2 项本轮未重跑，原独立添加验证见[添加运行会话](<../../shared-service/docs/impl/runtime-add-service.md#验证入口>)。

添加驱动已进一步接通[多批次取排液](<../../shared-service/docs/impl/add-multiple-batches.md>)和[前置多循环](<../../shared-service/docs/impl/pre-clean-cycle.md>)。前置多循环完成后的当前关键验证为 10 个文件、106 项测试通过，含实际三次前清洗、服务两次前清洗、故障保留及完整重放。

[任务日志应用及 HTTP](<../../shared-service/docs/impl/task-log-query.md>)的 59 项关键验证已通过，客户端入口继续通过上述正式验收。当前类型检查、构建和 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告，客户端增量未增加警告。独立只读审查未发现确定缺陷或阻断主流程的关键覆盖缺口。

## M1-G2 剩余范围

- 正式服务继续接入启动、滴加、滴定和独立清洗，并完成混合计划装配；单振荡见[运行会话验收](<../../shared-service/docs/impl/runtime-shake-service.md>)。
- 固定版本视觉项目及独立模拟视觉客户端接通滴定。
- 完成停止、故障、未知影响与恢复的整体验收，以及计划要求的真实字节传输验证。
- 在干净目录安装构建产物，完成 CLI/MCP 包验收。

当前服务的设备模式为模拟，hardware_verified 保持 false。源码构建产物的阶段验收与干净目录安装包验收分别维护。
