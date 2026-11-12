# DSH 插件实现状态

首批 MCP 已通过 stdio 接入正式独立服务，完成等待、单 UV、单加水及单添加。[M1-G1](<../../../docs/impl/m1-g1-acceptance.md>)的客户端日志详情待接入，阶段验收保持未完成。正式 bundle、preset、skill 和面板仍待实现。MCP 的能力和输入规则见[工具契约](<../spec/mcp-tools.md#m1-首批装配>)。

## MCP 入口

构建后使用 Node.js 24 启动：

```powershell
node dist/dsh/src/mcp/stdio.js --runtime "<已初始化且正在运行的服务目录>"
```

[stdio 入口](<../../src/mcp/stdio.ts>)只传 MCP 消息。启动参数错误写入 stderr。适配器读取运行目录中的 mcp 用途凭据，通过认证 HTTP 客户端访问原服务。[独立模拟服务](<../../../shared-service/docs/impl/runtime-add-service.md>)提供正式 CLI 启动入口，[MCP 独立服务验收](<mcp-runtime-acceptance.md>)覆盖等待、UV、加水、添加、客户端切换和服务重启。

[服务器](<../../src/mcp/server.ts>)静态注册 4 个工具。工具名称、参数 Schema 和字段缺省值由[定义模块](<../../src/mcp/schemas.ts>)维护。

| 工具 | 已接入行为 |
|---|---|
| execute_moves | 默认预览；确认后受理模拟任务；同步等待或立即返回 |
| get_execution_status | 查询或有界等待指定任务 |
| get_request_status | 按原请求标识查询受理结果 |
| get_lab_diagnostics | 查询当前实例和服务能力 |

[等待逻辑](<../../src/mcp/task-wait.ts>)使用单调截止点。总期限耗尽返回 wait_timeout，提前连接失败返回 connection_lost。后续 HTTP 错误保留最后任务快照，并标记 fresh=false。已知任务和请求标识继续返回，适配器不重投运动。

## 验证

[MCP 主流程](<../../tests/mcp-stdio.windows.test.ts>)使用真实 stdio 子进程、认证 HTTP、文件 Worker 和独立模拟 Pico。验证覆盖默认预览零业务写入、500 步 UV 结算和 MCP 用途请求查询。等待超时及 stdio 退出后任务继续，新会话可查询终态并执行等待计划。

[输入边界](<../../tests/mcp-server.test.ts>)验证工具清单、条件必填和单个 JSON 文本结果。[等待回归](<../../tests/mcp-task-wait.test.ts>)验证首次与后续查询耗尽总期限、HTTP 授权失败保留快照，以及提前连接超时。

本轮关键验证第 3 轮通过：MCP 3 个文件、8 项测试。现有 HTTP 客户端与 HTTP/CLI 另有 27 项回归通过。新增工具定义的首轮上下文为 4 个工具、6194 个 UTF-8 字节。计量对象为序列化工具清单，不含宿主提示词。

## 后续接入

任务管理、布局与数据、原生命令和视觉工具等待对应服务能力。完整文件发布与恢复的入口见[共享服务实现状态](<../../../shared-service/docs/impl/README.md>)。独立目录包验收继续由[实施计划](<../../../docs/spec/implementation-plan.md>)安排。正式包和实际 DSH 安装仍需单独验收。
