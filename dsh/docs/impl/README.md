# DSH 插件实现状态

首批 MCP 已通过 stdio 接入正式独立服务，完成等待、单 UV、单加水、单添加、[单振荡](<../../../shared-service/docs/impl/runtime-shake-service.md>)、[单独立清洗](<../../../shared-service/docs/impl/runtime-clean-service.md>)、[单滴加](<../../../shared-service/docs/impl/runtime-dropwise-service.md>)及[单Start](<../../../shared-service/docs/impl/service-start.md>)，并通过 logs 详情查询任务记录。[M1-G1](<../../../docs/impl/m1-g1-acceptance.md>)已通过。正式 bundle、preset、skill 和面板仍待实现。MCP 的能力和输入规则见[工具契约](<../spec/mcp-tools.md#m1-首批装配>)。

## MCP 入口

构建后使用 Node.js 24 启动：

```powershell
node dist/dsh/src/mcp/stdio.js --runtime "<已初始化且正在运行的服务目录>"
```

[stdio 入口](<../../src/mcp/stdio.ts>)只传 MCP 消息。启动参数错误写入 stderr。适配器读取运行目录中的 mcp 用途凭据，通过认证 HTTP 客户端访问原服务。[独立模拟服务](<../../../shared-service/docs/impl/runtime-add-service.md>)提供正式 CLI 启动入口，[MCP 独立服务验收](<mcp-runtime-acceptance.md>)覆盖8类已装配动作、客户端切换和服务重启。

[服务器](<../../src/mcp/server.ts>)静态注册 4 个工具。工具名称、参数 Schema 和字段缺省值由[定义模块](<../../src/mcp/schemas.ts>)维护。

| 工具 | 已接入行为 |
|---|---|
| execute_moves | 默认预览；确认后受理模拟任务；同步等待或立即返回 |
| get_execution_status | 默认查询或有界等待任务；logs 详情立即返回一页任务记录 |
| get_request_status | 按原请求标识查询受理结果 |
| get_lab_diagnostics | 查询当前实例和服务能力 |

[等待逻辑](<../../src/mcp/task-wait.ts>)使用单调截止点。总期限耗尽返回 wait_timeout，提前连接失败返回 connection_lost。后续 HTTP 错误保留最后任务快照，并标记 fresh=false。已知任务和请求标识继续返回，适配器不重投运动。

## 任务日志详情

get_execution_status 指定 detail=logs，并提供 task_id；可传 limit 和 cursor。适配器使用 mcp 凭据发送单次 GET，结果保留 HTTP 客户端结构，并在顶层返回 task_id。分页位置和固定边界由[共享服务](<../../../shared-service/docs/impl/task-log-query.md>)处理。

[参数定义](<../../src/mcp/schemas.ts>)保存 Status 和 Logs 两个闭合对象的联合，根补 object 类型及合并属性以满足 SDK 工具 Schema。Logs 只接受分页参数，Status 只接受等待参数；默认模式为 Status。[服务器](<../../src/mcp/server.ts>)在构造时固定两个具体详情类，共用调用边界验证和取消检查。Logs 不进入状态轮询。

## 验证

[MCP 主流程](<../../tests/mcp-stdio.windows.test.ts>)使用真实 stdio 子进程、认证 HTTP、文件 Worker 和独立模拟 Pico。验证覆盖默认预览零业务写入、500 步 UV 结算和 MCP 用途请求查询。等待超时及 stdio 退出后任务继续，新会话可查询终态并执行等待计划。

[输入边界](<../../tests/mcp-server.test.ts>)验证工具清单、条件必填和单个 JSON 文本结果。[等待回归](<../../tests/mcp-task-wait.test.ts>)验证首次与后续查询耗尽总期限、HTTP 授权失败保留快照，以及提前连接超时。

任务日志增量第 2 轮通过：MCP 输入 6 项、正式服务定向 2 项；CLI 及完整阶段证据见[M1-G1 验收](<../../../docs/impl/m1-g1-acceptance.md>)。当前工具清单为 4 个工具、7142 个 UTF-8 字节。计量对象为序列化工具清单，不含宿主提示词。

## 后续接入

任务管理、布局与数据、原生命令和视觉工具等待对应服务能力。完整文件发布与恢复的入口见[共享服务实现状态](<../../../shared-service/docs/impl/README.md>)。独立目录包验收继续由[实施计划](<../../../docs/spec/implementation-plan.md>)安排。正式包和实际 DSH 安装仍需单独验收。
