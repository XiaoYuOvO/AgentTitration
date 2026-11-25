---
name: at-lab
description: 把自然语言实验要求转为可打开的实验计划，核对药品、来源、库存和各管预算。管理资源、模拟任务和现场处置。
---

# 操作 AgentTitration

在 DSH 的 `agent-titration` preset 中，以下工具名均带 `mcp__at_lab__` 前缀。例如，`execute_moves` 对应 `mcp__at_lab__execute_moves`。通用 MCP 客户端使用连接中公布的名称。

## 创建和复核实验计划

1. 读出用户的目的、样品和对照、每管用量与初始液量、顺序、重复次数及终点。只追问会改变方案的缺失条件。用户已明确为空管时填写 0。把 µL 除以 1000 换成 ml。
2. 用 `get_lab_diagnostics` 查询服务模式与支持的动作。用 `query_lab_layout` 查询当前执行布局；读到足够的目标管、容量、固定液源及来源格位为止。目录分页以返回的游标继续。若用户允许自行选管，从有效布局选择。来源的 x、y 是格位，depth_z 取已知的现场声明或配置依据。
3. 药品按 `query_lab_data` 的 drugs → batches → sources → inventory 关联，核对浓度单位、活跃来源、已知余额与预留；固定水路用布局中的 valve_water 绑定。现场库存与模拟执行快照要分别标明。滴定用 vision_projects 查询固定版本和终点策略，必要时先查 vision_capabilities、vision_models。缺少所需项目时用 `save_vision_project` 预览，取得登记授权后创建。
4. 把用户的实验步骤展开为动作。add、dropwise 与 titrate 指定来源、目标管和 ml；water 指定目标管和 ml；shake 的 cycles 是全架往返次数；wait 用秒。clean 的 cycles 是清洗次数。uv 是独立液路输液。只有实验要求或当前设备准备条件需要时才添加 start，且只能放在开头。滴定用最大预算核算容量，并附固定视觉项目的标识与版本。
5. 创建计划时直接用 `save_experiment_plan`，填入易识别的 name、含实验目的与资源依据的 notes、move_list、initial_volumes_ml 和 expected_revision=0。此工具先调用正式预览，成功后保存草稿。只要求试算时用 `execute_moves` 默认预览。预览定位到字段错误时，修正该字段后再试。资源证据矛盾或条件不足时报告所缺事实。保存回执的 sources 按 action_index 列出本方案实际使用的来源与批次。模拟与现场布局标识不同时，分别说明适用对象；模拟方案引用模拟绑定，现场余量单列为待核实。
6. 用 `query_experiment_plans` 按名称重新读取保存的步骤。逐项核对草稿说明与实际动作、单位和计算结果。按用户要求报告数量；仅在实验需要时计算倍数、浓度或百分比。使用中文动作名。向用户交付计划名称、修订、逐步操作、逐管初始量/加入量/最大液量/容量、核对过的资源、需要现场确认的条件和执行状态。修改现有计划时先读取修订，更新使用 expected_revision。重名或版本冲突先查询现有记录，再核对用户意图。

独立试算用 `execute_moves`。例如，预览一次短等待的参数为

```json
{"move_list":[{"action":"wait","seconds":0.01}]}
```

保存计划用 `save_experiment_plan`。下面的管号与初始液量用于说明输入形状，实际填写时取本次布局和用户声明。

```json
{"name":"清水混匀","notes":"检查空管加水后的混匀流程。","expected_revision":0,"initial_volumes_ml":{"0":0},"move_list":[{"action":"water","target_tube":0,"volume_ml":0.4},{"action":"shake","cycles":2},{"action":"wait","seconds":10}]}
```

## 实验资源管理

用 `query_lab_data` 读取目录和当前版本。按需用 schemas 分区取得字段契约。用 `edit_lab_data` 预览一组关联变更，再按用户授权提交同一份内容与预期版本。区分盘点的绝对余额、同批补充的增量、换批的初始余额。用户选择本地文件批量处理时，`import_lab_data` 先预览差异，确认后提交；`export_lab_data` 按指定范围与格式保存。报告受影响记录、版本、回执和需人工完成的事项。

## 提交和查询

- 模拟执行使用同一份预览计划，加入 `confirm=true`、`mock=true` 和当前 `service_instance_id`。保留返回的 `request_id` 和 `task_id`。
- 用户要求现场执行时，先交付已复核的计划和现场前提，由管理端按授权提交。DSH 的 MCP 用途可提交模拟任务；模拟也须取得用户同意。
- 用 `get_execution_status` 和 `task_id` 查询进度。等待超时或 stdio 断开后，已受理任务继续运行。重新连接后查询原任务；只取得请求标识时用 `get_request_status` 查询原请求。服务实例已更换时，重新核对任务与现场再决定后续操作。
- 读取日志使用 `detail=logs`，沿 `next_cursor` 继续取页。向用户报告任务状态、暂停原因或终态，以及相应的任务标识。

## 处置暂停

先查询最新任务状态、允许操作和版本。需要暂停或取消时分别使用 `pause_execution` 和 `cancel_execution`，再查任务确认结果。恢复前核对本次暂停原因与用户的现场声明。

- 滴定预算不足时，取得现场目标管液量、追加预算和授权，再用 `revise_titration_budget` 提交。默认维持暂停。恢复时使用当前任务版本、计划修订和暂停标识。[预算与恢复](../../../shared-service/docs/spec/titration-budget-and-resume.md)
- 已知余液按当前暂停要求完成现场处置，取得实际空针筒声明后调用 `resume_execution`。出现未决设备影响时，用 `get_device_reconciliation` 读取案例和缺失项，记录用户确认的观测与授权，再用 `submit_device_reconciliation` 提交。历史未知交付量保持未知。[设备人工核对](../../../docs/spec/reconciliation.md)
- 需要盘点、补充或换批时，核对来源、批次、实测量和版本，用 `edit_lab_data` 预览变更，经确认后提交。版本冲突时重新查询并核对差异。[现场数据](../../../docs/spec/lab-data.md)

工具的参数和默认值见[工具契约](../../docs/spec/mcp-tools.md)。调用时以当前 MCP 连接公布的工具及输入 Schema 为准。
