# DSH 插件实现状态

MCP 通过 stdio 接入正式独立服务。服务按本次会话装配的 `capabilities.supported_actions` 受理计划，依次调度多动作组合。客户端可预览计划、提交任务、查询进度和分页日志。实验操作 skill 从发布包的 `dsh/skills/at-lab/SKILL.md` 读取。包根的 Host 入口挂载 `labData`。查询、编辑及文件操作共用应用服务，stdio 额外负责工具输入校验与单个 JSON 文本输出。Remote、会话装配及面板按[插件交付](<../spec/build-delivery.md>)验收。见[动作受理与调度](<../../../shared-service/docs/impl/action-sequencing.md#受理与能力>)和[MCP 工具契约](<../spec/mcp-tools.md#m1-首批装配>)。

## MCP 入口

构建后使用 Node.js 24 启动：

```powershell
node dist/dsh/src/mcp/stdio.js --runtime "<已初始化且正在运行的服务目录>"
```

[stdio 入口](<../../src/mcp/stdio.ts>)只传 MCP 消息。启动参数错误写入 stderr。适配器读取运行目录中的 mcp 用途凭据，通过认证 HTTP 客户端访问原服务。[独立模拟服务](<../../../shared-service/docs/impl/runtime-service.md#持锁恢复与应用装配>)提供正式 CLI 启动入口，[MCP 独立服务验收](<mcp-runtime-acceptance.md>)覆盖多动作计划、客户端切换及服务重启。服务状态通过 `capabilities.supported_actions` 列出本次会话装配的动作。

[服务器](<../../src/mcp/server.ts>)按[工具契约](../spec/mcp-tools.md)静态装配工具，覆盖模拟任务、任务管理、诊断、布局、视觉资源与人工核对。工具名称、参数 Schema 和默认值在[定义模块](<../../src/mcp/schemas.ts>)维护。滴加或滴定因已知余液暂停时，`resume_execution` 将现场清空声明、计划修订、任务版本和暂停标识一并转交服务。滴加声明另关联当前动作与授权来源，滴定声明关联终点事件。见[MCP 工具契约](<../spec/mcp-tools.md#m1-首批装配>)。

[等待逻辑](<../../src/mcp/task-wait.ts>)使用单调截止点。总期限耗尽返回 wait_timeout，提前连接失败返回 connection_lost。后续 HTTP 错误保留最后任务快照，并标记 fresh=false。已知任务和请求标识继续返回，适配器不重投运动。

## 任务日志详情

get_execution_status 指定 detail=logs，并提供 task_id；可传 limit 和 cursor。适配器使用 mcp 凭据发送单次 GET，结果保留 HTTP 客户端结构，并在顶层返回 task_id。分页位置和固定边界由[共享服务](<../../../shared-service/docs/impl/journal-storage.md#任务日志分页>)处理。

[参数定义](<../../src/mcp/schemas.ts>)保存 Status 和 Logs 两个闭合对象的联合，根补 object 类型及合并属性以满足 SDK 工具 Schema。Logs 只接受分页参数，Status 只接受等待参数；默认模式为 Status。[服务器](<../../src/mcp/server.ts>)在构造时固定两个具体详情类，共用调用边界验证和取消检查。Logs 不进入状态轮询。

## 验证

[MCP 主流程](<../../tests/mcp-stdio.windows.test.ts>)使用真实 stdio 子进程、认证 HTTP、文件 Worker 和独立模拟 Pico。测试核对默认预览时业务写入次数为 0、UV 完成 500 步结算，以及 MCP 用途凭据可查询对应请求。等待超时或 stdio 退出后，任务继续执行。新会话可查询终态并执行等待计划。

[输入边界](<../../tests/mcp-server.test.ts>)验证工具清单、条件必填和单个 JSON 文本结果。[等待回归](<../../tests/mcp-task-wait.test.ts>)验证首次与后续查询耗尽总期限、HTTP 授权失败保留快照，以及提前连接超时。

[输入边界测试](<../../tests/mcp-server.test.ts>)统计序列化工具清单的 UTF-8 字节数。CLI 及 G1 阶段证据见[M1-G1 验收](<../../../docs/impl/m1-g1-acceptance.md>)。

`query_lab_data` 的 `schemas` 分区把 `name` 送至共享服务的只读字段契约接口。工具沿用服务返回的定义，调用方可据此构造资源记录和库存变更项。[字段契约查询](<../../../docs/spec/lab-data.md#字段契约查询>)。

## 软件分发

布局与药品面板通过 Host 访问现场数据。CLI、MCP、Host 和面板从同一份上位机包交付。安装、界面操作与卸载见[本地安装与验证](local-package-installation.md)。原生命令按[工具契约](../spec/mcp-tools.md)开放；文件发布和恢复见[共享服务实现状态](../../../shared-service/docs/impl/README.md)。
