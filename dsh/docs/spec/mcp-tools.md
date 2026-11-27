# MCP 工具契约

## 范围

MCP 适配器通过 stdio 提供实验工具，通过[本机 API](<../../../docs/spec/client-api.md>)访问共享服务。用途权限由服务端检查，输入遵守[动作对象](<../../../docs/spec/plan-contract.md>)和[数值规则](<../../../docs/spec/numeric-contract.md>)。

## 规划与操作入口

统一 DSH 预设通过[能力发现](single-agent-experiment-cycle.md)按需公布工具。下列完整工具表适用于通用 stdio 客户端。

## M1 首批装配

M1 工具复用共享服务的 HTTP 路由。

| 工具 | 首批支持范围 | HTTP 路由 |
|---|---|---|
| save_experiment_plan、query_experiment_plans | 保存经预览的计划草稿、分页列出摘要或读取完整草稿。名称、版本和返回值见[计划工作区](plan-workspace.md) | 保存前 POST /plans/preview；草稿由 DSH 管理 |
| execute_moves | 按当前服务模式、MCP 授权及提交确认预览或提交计划，同步等待或异步返回 | POST /plans/preview、POST /tasks |
| get_execution_status | 读取当前状态和允许操作、有界等待、分页读取任务日志、视觉结果或产物索引 | GET /tasks/:task_id、GET /tasks/:task_id/logs、GET /tasks/:task_id/vision-results、GET /tasks/:task_id/artifacts |
| get_request_status | 按用途查询原请求 | GET /requests/:purpose/:request_id |
| get_lab_diagnostics | 查询服务能力、设备、校准现场处置进度、配置、权威存储诊断或指标 | GET /service、GET /devices、GET /calibration/disposition、GET /config、GET /diagnostics |
| pause_execution、resume_execution、cancel_execution | 管理当前服务支持的任务，检查已发布状态与控制边界。滴定恢复按[管理契约](<../../../shared-service/docs/spec/titration-budget-and-resume.md>)核对版本、暂停原因及相应声明 | POST /tasks/:task_id/pause、/resume、/cancel |
| revise_titration_budget | 声明现场液量并追加滴定预算 | POST /tasks/:task_id/budget-revisions |
| query_lab_layout | 分页读取当前或指定任务固定的布局 | GET /layout |
| edit_lab_data | 预览或提交药品、批次、来源、现场布局以及现场库存盘点、补充和换批 | POST /lab-data/changes/preview、POST /lab-data/changes |
| import_lab_data | 预览或提交现场 JSON 或 XLSX 文件 | GET /lab-data/imports/limits、POST /lab-data/imports/preview、POST /lab-data/imports |
| export_lab_data | 按范围导出现场 JSON 或 XLSX 并核对文件摘要 | POST /lab-data/exports、GET /lab-data/exports/:export_id |
| query_lab_data | drugs、batches、sources 查询[来源目录](../../../docs/spec/lab-data.md#来源目录查询)，inventory 查询[现场库存](../../../docs/spec/lab-data.md#来源库存查询)，layout 查询[现场布局](../../../docs/spec/lab-data.md#现场布局查询)，schemas 读取字段契约，vision_projects 与 vision_models 查询视觉项目和模型 | GET /lab-data/{section}、GET /lab-data/schema、GET /vision/capabilities、GET /vision/projects、GET /vision/projects/:project_id/versions/:version、GET /vision/models、GET /vision/models/:model_id |
| save_vision_project | preview 校验项目，create 创建版本 1，new_version 按预期版本登记下一固定版本 | POST /vision/projects/preview、POST /vision/projects、POST /vision/projects/:project_id/versions |
| view_camera | 按摄像头 ID 读取已开放的近期画面 | GET /cameras/:camera_id/frame |
| analyze_standard_curve | 取一张九管同框画面，按固定 ROI 计算标曲并给出样品浓度，登记测量记录 | POST /measurements/standard-curve |
| calibrate_standard_curve | 预览或登记 ROI 标定：自动分窗返回候选管窗与标注图，确认后写入 | POST /measurements/standard-curve/calibrations |
| get_device_reconciliation | 读取已发布的核对案例及未决影响 | GET /reconciliations、GET /reconciliations/:reconciliation_id |
| submit_device_reconciliation | 登记历史影响的人工处置或按[核对契约](../../../docs/spec/reconciliation.md)结案已结算的中断任务 | POST /reconciliations/:reconciliation_id/observations |

输入 Schema 接受完整动作集合。MCP 读取[服务能力](<../../../docs/spec/client-api.md#地址认证与会话>)了解已装配的动作，提交时由服务核对计划与实时条件。`confirm=true` 且 `mock=false` 仅用于现场实例。管理用途可提交。MCP 用途须由管理配置启用 `access.mcp_field_submit_enabled`，缺省关闭。服务按[计划准入](../../../docs/spec/plan-contract.md#校验顺序与错误)复核库存、归零参考、停机、设备能力及本次计划所用资源。

get_execution_status 默认使用 status，接收 task_id 和可选 wait_timeout_ms。logs、vision_results 和 artifacts 接收 task_id、必填 detail 和可选 limit、cursor，立即返回[已刷盘任务记录](<../../../shared-service/docs/spec/persistence-and-recovery.md>)或[脱敏的终点结果和产物索引](<../../../docs/spec/vision-projects.md#结构化结果与产物>)。工具 Schema 根为 object，各模式使用闭合参数对象。处理器通过完整静态表分派，共用认证客户端、输入验证和取消检查，返回单个 JSON 文本。plan 与 units 尚待实现。

入口为编译后的 dsh/src/mcp/stdio.js，参数为 --runtime 与运行目录。适配器读取该目录凭据中的 mcp 用途令牌；CLI 继续读取 management 用途。每个适配器进程固定目录身份和服务实例。实例变化时返回错误，写请求不自动重投。stdio 只传 MCP 消息，启动错误写 stderr。

适配器使用现有 MCP SDK 的协议 Server，发布与模型兼容的 JSON Schema。定长单项元组以对象形式的 items 和原长度边界公布，输入校验继续使用原 TypeBox 契约。工具由静态完整处理器表装配，输入在调用边界验证。预览 Schema 复用公共计划字段，不隐式填入动作参数。

同步等待使用单调时钟和同一截止点。默认等待 30000 ms，上限为 120000 ms。轮询间隔最多 100 ms，每次 HTTP 查询使用剩余期限，单次连接最多等待 10000 ms。已暂停或终态立即返回。execution_blocked 非空时返回当前状态，return_reason 为 blocked。工具取消或 stdio 断开只结束客户端等待。

工具文本保存 HTTP 客户端的 kind、status、value 或 code、correlation 及 write_outcome。execute_moves 另在顶层保存本次 request_id，等待查询不会覆盖该值。同步结果保留 acceptance 受理记录和已知 task_id。等待结果附 return_reason 与 fresh；无法取得新快照时保留最后任务快照，fresh=false，并另存 connection_error。等待上限为 wait_timeout，连接失败为 connection_lost。HTTP 非成功、传输失败及参数错误设置 isError；成功查询的任务结论不影响 isError。

首批验收使用真实 stdio 子进程、环回 HTTP、文件 Worker 和模拟 Pico，核对默认预览时业务写入次数为 0、500 步结算、原请求查询、实例不匹配时拒绝请求，以及客户端退出后任务继续执行。[独立服务验收](<mcp-runtime-acceptance.md>)覆盖正式 CLI 启动、服务重启和恢复后的实验占用检查。每项新增功能单独计算验证轮次。

## 输出格式

工具调用返回一个 JSON 元数据文本，使用 MCP text 内容块。结果以[API 响应](<../../../docs/spec/client-api.md>)为基础，包含当前实例、业务数据或固定错误对象。`view_camera` 成功时同时返回一个 JPEG image 内容块，见[摄像头工具](camera-settings.md)。

文本前后不附加自然语言摘要，不重复提供 structuredContent。任务标识、请求标识、版本、状态、暂停原因和处置要求采用固定字段。

工具调用失败使用 error，并设置 MCP isError。成功查询到失败或中断任务时，返回该任务状态；查询成功不改写任务结论。

列表、布局、日志和详情采用有界输出，明确提供 next_cursor 或完整标记。调用方用对应工具继续取详情，不能用省略后的数据推断完整计划。

## 写请求与发现

写工具显式接收 service_instance_id，任务修改另接收 expected_task_version。调用方从查询结果取得当前值。过期时返回冲突，不由适配器替换版本重试。

request_id 可省略，适配器在本次写调用发送前生成，并在所有可返回的结果中提供。一次调用内的重试保留同一标识和业务内容。调用方提供标识时，适配器沿用该值。

响应丢失且不知道生成的标识时，调用方先查询任务与现场。适配器不能因等待超时、连接中断或新服务实例而生成新标识重投。当前进程内的请求结果通过 get_request_status 查询。

只读与预览不生成写请求。布局、列表和状态结果提供 service_instance_id，供后续写入使用。

## 工具清单

| 工具 | 职责 |
|---|---|
| query_lab_layout | 查询当前或指定任务固定的布局 |
| execute_moves | 预览计划，或向已授权的当前实例提交任务 |
| preflight_experiment_draft | 统一预设的只读工具，用当前 MCP 身份检查指定草稿修订。模拟为默认模式，实机用 `pico_field`。与提交共用条件，检查成功时也不产生任务。详见[工具披露](single-agent-experiment-cycle.md) |
| get_execution_status | 按 task_id 查询或等待任务状态，读取明确详情 |
| save_experiment_plan、query_experiment_plans | 保存和重新打开实验计划草稿 |
| list_executions（待实现） | 发现任务，默认只列未结束任务 |
| pause_execution | 在单元边界暂停任务 |
| cancel_execution | 阻止后续节点并进入取消流程 |
| resume_execution | 检查恢复资格后继续任务 |
| revise_titration_budget | 声明现场液量并追加预算 |
| get_request_status | 查询当前服务进程内的请求记录 |
| get_lab_diagnostics | 查询设备、脱敏配置和诊断记录 |
| get_device_reconciliation | 查询案例列表或指定案例的核对要求 |
| submit_device_reconciliation | 按现场结果和明确授权提交核对项 |
| query_lab_data | 有界查询药品、批次、来源、库存、布局和视觉项目能力 |
| edit_lab_data | 预览或提交类型化数据、库存修改 |
| import_lab_data | 预览或提交 JSON/XLSX 编辑差异 |
| export_lab_data | 导出包含编辑基线的 JSON/XLSX |
| save_vision_project | 校验预览、创建项目或保存项目新版本 |
| execute_device_command（待实现） | 提交获准的原生命令 |

暂停、取消、恢复与预算修订各用独立工具。管理工具返回受理结果和当前任务状态，最终状态通过任务查询取得。

## query_lab_layout

使用 `task_id` 查询任务固定布局，省略时查询当前有效布局。`limit` 与 `cursor` 使用[布局查询契约](<../../../docs/spec/client-api.md#http-路由>)，响应保留服务实例、查询范围和下一页游标。

## execute_moves

| 参数 | 规则 |
|---|---|
| move_list | 必填，非空动作对象数组，只接受新格式 |
| initial_volumes_ml | 默认 {}，按计划契约校验全部声明 |
| confirm | 默认 false；false 只校验并预览 |
| mock | 默认 true；确认执行时决定模拟或真实模式 |
| async_exec | 默认 false，同步等待；true 立即返回受理结果 |
| wait_timeout_ms | 同步等待默认 30000，受配置上限限制 |
| service_instance_id | 确认执行时必填 |
| request_id | 确认执行时可提供，省略则由适配器生成 |

组合行为如下：

| confirm | mock | 结果 |
|---|---|---|
| false | true 或 false | 计划校验与预览，不创建任务 |
| true | true | 受理模拟任务，使用独立模拟硬件适配器 |
| true | false | 现场实例按 MCP 现场提交开关和计划准入条件受理。模式不符或未开放现场提交时返回对应错误 |

运行已保存的修订时，Agent 自动按实际用途和目标模式复核[前置条件](../../../docs/spec/plan-contract.md#校验顺序与错误)。计划资源返回每个来源的孔索引和该来源在执行布局的已登记液面，缺少记录时液面为空。错误回执逐条保留字段路径、错误码和服务给出的原因；预检条目另带处置办法与对应 DSH 入口。建立运行身份后，提交及查回错误均带原请求号、原服务实例与已知的任务号。已有 HTTP 回执时报告是否登记，传输失败时报告明确未送达或送达未知。复用已受理任务也返回原请求与实例。明确未登记的运行可用同一修订和序号重试；受理结果未知时先查原请求。响应格式不兼容时，工作台与 MCP 提示核对共享服务和插件构建并重建连接。裸 Pico 模拟板使用独立模拟资源和模拟外设，主机模拟使用软件对端。

同步等待在以下边界返回：任务进入 paused、任务终态、等待上限、连接中断。返回原因用 return_reason 表达，分别为 paused、terminal、wait_timeout、connection_lost。异步受理为 accepted，预览为 preview。

暂停后返回暂停原因、待处理事项和允许操作。超时只结束等待，不能取消任务或改变单元状态。断线返回已知 task_id、request_id 和最后已知状态，明确标记其不是最新快照。

## get_execution_status

必须提供 task_id。wait_timeout_ms 默认 0，立即返回；正值等待至 paused、终态或上限。已暂停或结束时立即返回。单次等待受与提交相同的配置上限约束。

当前 detail 支持 status、logs、vision_results 和 artifacts，默认 status。分页详情均立即读取。

各模式提供任务标识、版本和所选数据的关联位置。状态模式的立即读取与等待返回同一种结构。完整进度、预算与记录字段由对应规格定义。

## list_executions（待实现）

scope 默认为 active，只列 accepted、running、pausing、paused、cancelling。历史查询显式使用 terminal 或 all，也可按明确状态筛选。

列表使用 limit、cursor，按创建顺序从新到旧返回摘要。无符合任务时返回空列表，不隐式选择最近的已结束任务。

## 任务管理工具

pause_execution、cancel_execution、resume_execution 均要求 task_id、service_instance_id、expected_task_version。任务因余液暂停时，运行分析与 recovery 能力查询均返回原任务的恢复参数，包括固定计划修订、暂停号和适用的动作身份。[滴定声明](../../../docs/spec/reconciliation.md#已知滴定余液)使用原任务 progress.endpoint.event_id 作为 endpoint_event_id。[滴加声明](../../../docs/spec/reconciliation.md#已知滴加余液)使用当前 action_id 并记录授权来源。设备状态版本读取自当前设备诊断。操作者声明清空后的针筒体积及参考位置后，resume_execution 在一次请求中提交这些数据。回执冲突时重新读取同一任务及设备的当前证据。request_id 可省略并由适配器生成。

暂停与取消遵守[单元边界](<../../../shared-service/docs/spec/command-and-task-lifecycle.md>)。恢复不重发已完成原语，不恢复结果未知、执行故障、故障中断、超时或服务重启后的原任务。合格受控急刹遵守[视觉契约](<../../../docs/spec/vision-collaboration.md>)。

revise_titration_budget 另需 pause_id、expected_plan_revision、declared_current_volume_ml、additional_budget_ml、reason 和 authorization_source。resume_after_revision 默认 false，保持暂停；true 时先检查追加与恢复的全部条件，再一并提交。具体规则见[预算修订](<../../../docs/spec/vision-collaboration.md#人工预算修订>)。

预算修订不修改原始执行事实，不解除未知锁定。确认授权与容量校验均需满足后才能提交。

## get_request_status

request_id 必填。purpose 默认 mcp，可明确查询获准用途的脱敏结果。返回当前 service_instance_id、受理状态、关联任务或设备操作及已有结果。

实例已变化时，当前查询缺少记录不能证明旧请求未执行。调用方重新取得任务和现场状态，不能改成新实例后自动重投。

## get_lab_diagnostics

`section=service` 为默认分区。设备分区默认返回每台设备的身份、状态版本、通信、运动许可、锁定、未决影响数、各资源停止状态及参考、注射泵计数与余液。物理量保留已知性、依据及未知原因。历史证据数组只给出数量。追溯某个事实时传入同一设备 ID、状态版本、摘要中的证据路径和分页起点，每页最多 100 条；版本变化时重新读取摘要。其他分区和管理端 [GET /devices](../../../docs/spec/client-api.md#http-路由) 维持各自的原始契约。

诊断查询只读取状态。配置、凭据和格式迁移写入由 management 客户端或 CLI 调用。人工核对使用专用工具。

## 人工核对工具

get_device_reconciliation 可提供 reconciliation_id 读取完整核对要求；省略时返回有界案例列表，scope 默认 open。支持 limit、cursor。结果包含当前实例、案例版本、设备状态版本、适用任务版本与 remaining_items。

submit_device_reconciliation 需要 reconciliation_id、service_instance_id、expected_reconciliation_version、expected_device_state_version、observations、reason 和 authorization_source。有未结束关联任务时另需 expected_task_version。request_id 可省略并由适配器生成。

调用方先取得用户的现场结果和明确授权。字段与条件见[人工核对](<../../../docs/spec/reconciliation.md>)。工具返回受理记录，完成结果提供新版本、缺失项、设备阻塞原因及原任务处置。原故障任务保持不可续跑。

核对可以逐项保存。全部必需项通过后，服务统一保存设备状态，并将原锁定暂停任务标为 failed。interrupted 等终态保持原值。部分核对不会开放新运动。

## 数据与视觉项目工具

`query_lab_data` 的 section 为 drugs、batches、sources、inventory、layout、vision_capabilities、vision_models、vision_projects 或 schemas。vision_capabilities 返回项目 Schema 版本、调速类型、录制参数与默认值。详情查询使用该分区的实体标识，列表使用 `limit` 和 `cursor`。`schemas` 返回指定资源或操作的 Schema。`section=vision_projects` 的列表可按 `limit` 和 `cursor` 查询每个项目的最新版本摘要。详情提供 `vision_project_id` 和 `vision_project_version`，返回完整的固定项目内容。模型目录查询使用 `section=vision_models`，列表可传 `limit` 和 `cursor`，详情只传 `model_id`。[视觉项目与模型契约](<../../../docs/spec/vision-projects.md>)

edit_lab_data 接收 mode=preview 或 commit，默认 preview，以及 changes、reason、authorization_source。commit 需公共写请求字段和受影响实体的预期版本。库存使用 replenish、count、replace_batch 操作，语义见[数据契约](<../../../docs/spec/lab-data.md>)。

import_lab_data 使用调用进程的文件权限读取 input_path，按 format 接受 JSON 或 XLSX。默认预览，明确提交时提供服务实例，重试沿用请求 ID。两种模式均需提供原因与授权来源。字段冲突返回业务路径，工作簿可定位的错误同时给出工作表、行和列。[文件输入与上限](../../../docs/spec/lab-data.md#管理端与-mcp-导入文件)

export_lab_data 接收 format、scope、output_path 和 service_instance_id，可带 request_id。stdio 入口按调用进程的文件权限保存导出。结果返回实际路径及包含格式、范围、版本和摘要的创建回执。文件冲突或下载失败返回已取得的回执及文件错误。[客户端保存规则](../../../docs/spec/lab-data.md#json-导出与基线)

save_vision_project 接收 mode=preview、create 或 new_version，默认 preview，以及结构化 project。new_version 另需 vision_project_id 和 expected_project_version。写入使用实例、请求、reason 与 authorization_source。返回项目 ID、固定版本、内容哈希及查询入口，不启动 C#。

滴定执行引用固定项目版本，模型与标签先通过 query_lab_data 取得。项目字段、Critical 策略、默认视频和结果读取见[视觉项目](<../../../docs/spec/vision-projects.md>)。

数据工具与[DSH 面板](<lab-data-panel.md>)共用 Host 应用操作。生成正式工具 schema 后，统计默认工具上下文，并检查分页、错误、权限和两种调用方的一致性。

## execute_device_command（待实现）

适配器连接时读取服务能力。MCP 原生命令权限关闭时不注册本工具。权限变更后重新加载 MCP 连接，更新工具列表；服务端即时检查当前权限。

工具要求 service_instance_id 和严格的 command 对象。request_id 可省略，wait_timeout_ms 默认 30000，0 表示只等待受理。非终态操作到期返回标识供查询。

command 使用当前固件的设备原语字段，包括整数脉冲、原始速度、通道与必要状态版本。线帧、CRC、SYNC 和编号由服务持有，调用方不能绕过调度写串口。

C# 分段适配器提交有限体积，服务统一量化。常规速度更新作用于下一段，显式停止与自然终点按[受控急刹](<../../../docs/spec/vision-collaboration.md#受控急刹>)核对执行量。具体原语见[AT1](<../../../docs/spec/pico-protocol.md>)，允许条件见[操作矩阵](<../../../docs/spec/at1-control.md#操作允许矩阵>)。

## 后续规格与验收

预算修订与视觉业务使用[视觉契约](<../../../docs/spec/vision-collaboration.md>)，核对使用[核对契约](<../../../docs/spec/reconciliation.md>)。配置上限见[服务配置](<../../../shared-service/docs/spec/runtime-and-discovery.md>)，正式工具 schema 随工程生成。开发时统计首轮工具上下文，字段规则只在参数 schema 定义一次。

MCP 验收覆盖：

- 默认预览、确认模拟与确认真实的组合。
- 默认同步 30 秒，暂停立即返回，超时与 stdio 断开不取消任务。
- task_id 必填，列表默认未结束，历史显式查询。
- 可选请求标识的生成、返回与响应丢失处置。
- 管理版本冲突、规范化去重及跨会话管理。
- JSON 文本输出可解析，错误和执行状态分别表达。
- 底层工具默认隐藏，重新加载后反映能力变化。
- 拒绝通过诊断和任务管理越过配置或凭据权限。
- 核对查询提供缺失项，写入检查现场授权、案例与设备版本。
