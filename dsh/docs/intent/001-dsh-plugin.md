# DSH 插件目标与约束

## 交付目标

DSH 插件通过本地 `.tgz` 同包提供 preset、skill、MCP 入口和共享设备服务。项目整体目标见[项目目标](<../../../docs/intent/project.md>)。

用户安装后可在 DSH 使用实验工具，无需为上位机服务配置 Python 环境。用户用自然语言说明目的、材料、用量和约束后，Agent 应核对可用资源并形成可复核的实验计划。规划时只向 Agent 提供实验所需信息与工具。模拟和现场水源由适配器分别解析。用户可从图形面板打开同一份计划、调整步骤、预览预算，并管理布局与药品数据。面板、CLI 与 Agent 共用共享服务的数据规则。

## MCP 兼容范围

- 保留 `query_lab_layout`、`execute_moves` 和 `get_execution_status`。
- move_list 使用按动作定义的对象数组，首版只接受新格式。
- 保留启动、添加、滴加、滴定、清洗、加水、UV、振荡和等待共 9 类动作。
- 保留 `confirm=false`、`mock=true` 的默认值。
- async_exec 默认 false，同步等待默认最多 30 秒，暂停时立即返回。
- 工具只返回 JSON 文本，使用固定业务与错误字段。

现场任务由管理端在取得用户授权后提交。DSH 的 MCP 用途可预览计划并提交模拟任务。`confirm=false` 时只校验并预览计划。

计划输入与液量约束统一引用[计划输入契约](<../../../docs/spec/plan-contract.md>)。适配器将请求交给共享服务，计划校验和实验编排由服务统一处理。

动作对象字段遵守[计划契约](<../../../docs/spec/plan-contract.md>)与[数值契约](<../../../docs/spec/numeric-contract.md>)。MCP 入口严格校验字段，预览反映当前动作语义。旧数组计划由调用方先转换。

## 会话与任务

MCP stdio 连接关闭后，已受理任务继续由共享服务执行。同步等待超时或断线只结束客户端等待，任务的取消和中断需要明确请求。

MCP 提供任务查询、暂停、取消、恢复及预算修订入口。用途权限与用户授权分别检查，具体约束见[客户端身份与权限](<../../../docs/spec/client-access.md>)。

新 MCP 会话可管理已有任务。请求恢复规则见[请求一致性与连接恢复](<../../../docs/spec/request-consistency.md>)，任务约束见[任务生命周期](<../../../shared-service/docs/spec/command-and-task-lifecycle.md>)。

## 安装验收

正式安装包需要验证 preset、skill 和 MCP 工具可用。共享服务及原生串口依赖必须来自安装后的包目录。

首版允许联网安装，安装后的本机设备运行支持离线。上位机只支持 Node.js 24，升级需先处置任务并停止共享服务。包名、入口、preset、skill 和构建验收见[插件交付](<../spec/build-delivery.md>)。
