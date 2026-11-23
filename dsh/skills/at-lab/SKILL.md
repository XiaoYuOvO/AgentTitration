---
name: at-lab
description: 使用 AgentTitration 的 MCP 工具预览实验计划、提交模拟任务、查询进度，并根据现场授权处理暂停、库存和滴定预算。用户要求真实执行时先核对服务能力。
---

# 操作 AgentTitration

在 DSH 的 `agent-titration` preset 中，以下工具名均带 `mcp__at_lab__` 前缀。例如，`execute_moves` 对应 `mcp__at_lab__execute_moves`。通用 MCP 客户端使用连接中公布的名称。

## 准备和预览

用 `get_lab_diagnostics` 查询 `section=service`，记录 `service_instance_id` 和支持的动作。用 `query_lab_layout` 核对管位，用 `query_lab_data` 核对药品、来源和库存。滴定还需确认固定视觉项目的标识和版本。列表有 `next_cursor` 时可继续查询。

把用户要求写成 `move_list` 动作对象数组。目标管初始液量按现场声明填写。把计划传给 `execute_moves`，先看预览中的动作、预算和校验结果。下面是一次 0.01 秒等待的预览参数。

```json
{"move_list":[{"action":"wait","seconds":0.01}]}
```

## 提交和查询

- 模拟执行使用同一份预览计划，加入 `confirm=true`、`mock=true` 和当前 `service_instance_id`。保留返回的 `request_id` 和 `task_id`。
- 真实执行需要用户明确授权本次计划，并要求服务支持真实模式。对应参数为 `confirm=true`、`mock=false`。收到 `UNSUPPORTED_MODE` 时向用户报告；需要改做模拟时与用户确认。
- 用 `get_execution_status` 和 `task_id` 查询进度。等待超时或 stdio 断开后，已受理任务继续运行。重新连接后查询原任务；只取得请求标识时用 `get_request_status` 查询原请求。服务实例已更换时，重新核对任务与现场再决定后续操作。
- 读取日志使用 `detail=logs`，沿 `next_cursor` 继续取页。向用户报告任务状态、暂停原因或终态，以及相应的任务标识。

## 处置暂停

先查询最新任务状态、允许操作和版本。需要暂停或取消时分别使用 `pause_execution` 和 `cancel_execution`，再查任务确认结果。恢复前核对本次暂停原因与用户的现场声明。

- 滴定预算不足时，取得现场目标管液量、追加预算和授权，再用 `revise_titration_budget` 提交。默认维持暂停。恢复时使用当前任务版本、计划修订和暂停标识。[预算与恢复](../../../shared-service/docs/spec/titration-budget-and-resume.md)
- 已知余液按当前暂停要求完成现场处置，取得实际空针筒声明后调用 `resume_execution`。出现未决设备影响时，用 `get_device_reconciliation` 读取案例和缺失项，记录用户确认的观测与授权，再用 `submit_device_reconciliation` 提交。历史未知交付量保持未知。[设备人工核对](../../../docs/spec/reconciliation.md)
- 需要盘点、补充或换批时，核对来源、批次、实测量和版本，用 `edit_lab_data` 预览变更，经确认后提交。版本冲突时重新查询并核对差异。[现场数据](../../../docs/spec/lab-data.md)

工具的参数和默认值见[工具契约](../../docs/spec/mcp-tools.md)。调用时以当前 MCP 连接公布的工具及输入 Schema 为准。
