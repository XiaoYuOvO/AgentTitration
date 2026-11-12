# M1-G1 验收核对

M1-G1 尚未通过：正式 CLI 和 MCP 已完成等待与单次添加，客户端任务日志入口仍待接入。[实施计划](<../spec/implementation-plan.md>)的 S2 要求完成任务并留存记录，A04 另要求从 CLI/MCP 查询任务及日志。记录留存和恢复已通过独立读链核对；任务日志 HTTP 入口已完成正式宿主验证，CLI/MCP 日志命令与工具详情仍待接入。

## 入口与权威记录

正式 CLI 通过 init 建立新临时运行目录，再通过 service run 启动独立服务。服务持有目录并装配真实文件 Worker、恢复写入器、认证 HTTP 和独立模拟 Pico。MCP SDK 客户端启动独立 stdio 进程，仅提供运行目录，由 mcp 用途凭据访问同一 HTTP 服务。

[恢复宿主](<../../shared-service/src/infrastructure/runtime/recovered-wait-application.ts>)在设备准备完成后发布 AllWait、SingleUv、SingleWater 和 SingleAdd。后台使用原添加驱动与串行提交端口；查询取得已发布实体。服务退出并释放目录后，测试使用 PublishedJournalReader 读取完整发布链。

| 验收项 | 已核对结果 | 实现及验证入口 |
|---|---|---|
| CLI 等待 | 正式受理及完成；CLI 查询任务和原请求 | [真实 CLI 测试](<../../shared-service/tests/service/service-run.windows.test.ts>) |
| CLI 单次添加 | 100 步添加、前后清洗、请求去重；重启查询旧成功任务并再次添加 | [添加运行会话](<../../shared-service/docs/impl/runtime-add-service.md>) |
| MCP 等待与查询 | 工具同步等待成功；会话切换和服务重启后查询，旧实例写请求保持未重投 | [独立服务测试](<../../dsh/tests/mcp-runtime.windows.test.ts>) |
| MCP 单次添加 | 100 步添加、1 次前清洗及 1 次后清洗；同请求取得同任务，查询父 Done 和预算 | [MCP 独立服务验收](<../../dsh/docs/impl/mcp-runtime-acceptance.md>) |
| 权威记录留存 | 测试进程直接读完整发布链，核对任务、预算、库存、空针筒及安全高度 | [CLI 测试](<../../shared-service/tests/service/service-run.windows.test.ts>)、[MCP 测试](<../../dsh/tests/mcp-runtime.windows.test.ts>) |
| CLI/MCP 日志查询 | HTTP 任务日志已完成分页与正式宿主重启验证；CLI 命令及 MCP logs 详情待接入，完成客户端验收后再关闭 M1-G1 | [任务日志实现](<../../shared-service/docs/impl/task-log-query.md>)、[MCP 详情契约](<../../dsh/docs/spec/mcp-tools.md#get_execution_status>) |
| 退出与恢复 | 客户端退出后任务继续；服务重启保留成功结果，将未完成等待置为 interrupted 并保留名额 | [MCP 恢复验收](<../../dsh/docs/impl/mcp-runtime-acceptance.md>) |

## 验证证据

独立添加装配的真实 CLI 测试 10 项通过，包含等待、加水、添加、重启、退出和诊断。MCP 独立服务共 4 项通过；添加在调整测试等待上限后定向通过，其他 3 项在同功能前一轮通过。具体数量、库存值和运行条件见[添加运行验证](<../../shared-service/docs/impl/runtime-add-service.md#验证入口>)。本轮逐项核对测试源码、原运行日志及当前装配代码。

添加驱动已进一步接通[多批次取排液](<../../shared-service/docs/impl/add-multiple-batches.md>)和[前置多循环](<../../shared-service/docs/impl/pre-clean-cycle.md>)。前置多循环完成后的当前关键验证为 10 个文件、106 项测试通过，含实际三次前清洗、服务两次前清洗、故障保留及完整重放。

[任务日志应用及 HTTP](<../../shared-service/docs/impl/task-log-query.md>)已通过 59 项关键验证，包含正式宿主的定向重启查询。当前类型检查、构建和 127 份 Schema 生成通过；lint 为 0 条错误、120 条复杂度警告。CLI/MCP 日志验收继续实施。

## M1-G2 剩余范围

- 正式服务继续接入启动、滴加、滴定、独立清洗和振荡，并完成混合计划装配。
- 固定版本视觉项目及独立模拟视觉客户端接通滴定。
- 完成停止、故障、未知影响与恢复的整体验收，以及计划要求的真实字节传输验证。
- 在干净目录安装构建产物，完成 CLI/MCP 包验收。

当前服务的设备模式为模拟，hardware_verified 保持 false。源码构建产物的阶段验收与干净目录安装包验收分别维护。
