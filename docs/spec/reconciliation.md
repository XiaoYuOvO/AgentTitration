# 设备人工核对与恢复

未结校准请求按[校准现场处置](../../shared-service/docs/spec/workbench-calibration.md)处理。管理端提交受影响资源的现场观察并确认参考重建步骤。原执行量与重建后参考分别记录，Agent 可查询原因和进度。

## 目标与权限

人工核对建立可供新任务使用的当前设备状态。MCP 与 management 用途均可提交，vision 只读取当前协作所需的处置摘要。调用方先取得用户给出的现场结果与明确授权。

故障中断、超时、结果未知及服务重启后的原任务保持不可续跑。全部故障影响处置完成时，服务一并将原锁定暂停任务标为 failed，释放实验执行槽位。已中断任务没有在途单元、未决操作、核对项、库存占用和预算预留时，可提交空观察结案，释放实验槽位。任务保持 interrupted，设备、液路、库存和历史交付量沿用现有依据。

现场服务重启后，已中断任务的槽位保留到核对结案。管理端确认机构已停稳后，可通过校准重连建立核对专用连接；它按已登记设备身份同步，只更新系统通信依据，并供核对单采集双板停止和系统读回。结案释放槽位，正常现场连接按启动流程复核。

核对结果、原执行事实和新任务分别关联。人工确认不能把未知历史执行量改成 0，也不能把原请求量补写成确认交付量。

## 核对单

同一设备同时维护一个 open 核对单，使用 reconciliation_id 和 version 控制并发。核对单关联受影响操作与任务。新增故障影响并入当前核对单，依赖依据变化时增加核对单版本。

GET /v1/reconciliations 使用 scope=open、resolved 或 all，默认 open，支持 limit、cursor 分页。GET /v1/reconciliations/{reconciliation_id} 提供：

- 标识、版本、当前 service_instance_id 与 open 或 resolved 状态。
- 原因、关联任务、原请求、设备操作及日志位置。
- 最新设备观测、历史状态参考和证据来源。
- 所需核对项、已提交项、仍缺失项和失效原因。
- 当前允许操作、设备阻塞原因和任务处置结果。

详情中的历史物理状态仅供核对。服务重启后，核对单和人工记录可以重建，物理依据需要再次核对。

## 核对范围与依据

服务按受影响资源生成必需项，覆盖停机状态、轴参考、阀位、针筒余量与来源。未受影响的资源不扩大核对范围。服务重启时，依赖旧物理状态的资源均需重新验证。

停机由本次已验证的设备观测确认。参考声明确定后续是否需要重建轴参考，历史执行量仍由原执行证据表达。

| 核对项 kind | value | 依据要求 |
|---|---|---|
| stopped | resource_id、stopped=true | 已验证设备观测的 evidence_id |
| axis_reference | 受影响轴、`reference_disposition=reestablish_before_motion` | 人工确认在下次运动前重建参考，位置和参考保持未知 |
| valve_state | `resource_id=VALVE`、`reference_disposition=reestablish_before_motion` | 人工确认在下次移液前重新设定并读回阀位，当前阀位保持未知 |
| syringe_contents | `resource_id=SYRINGE`、`volume_ml=0`、`source=null` | 人工声明针筒已空 |
| target_contents | `tube_id`、`declared_current_volume_ml` | 人工声明目标管当前液量 |
| source_stock | source_id、batch_id、declared_volume_ml | 对未知来源吸液影响的现场库存声明 |
| historical_effect | `operation_id`、`disposition` | 人工说明已处理或确认无法重建的历史影响 |

一般运动中断按实际受影响的轴、阀、针筒和来源列项。先取得本实例当前通信代次的双板停止与无在途、许可关闭系统读回，再按原操作登记未知历史量和各项现场声明。原任务为锁定暂停或中断、受影响的操作均可追溯、来源余额和目标管液量在登记容量内时，可一次提交结案。保存新的现场库存、释放受影响的预留并终止原锁定任务。轴和阀的延后重建声明保留资源未知状态。完成结案后进入正常校准，实机用到该资源时复核其当前参考和阀位。专用滴定段仍按其分段预算、终点和在途段约束结案。

每项保存 basis、evidence_ids、note 和观察时间。basis 使用 device_verified 或 operator_declared。人工声明保存授权来源，不标为传感器实测。

`historical_effect.disposition` 取 `operator_accounted` 或 `unreconstructable_acknowledged`。历史量无法重建时保留为 `null`，并保存现场处理结果和用户确认。

## 分步提交

POST /v1/reconciliations/{reconciliation_id}/observations 提交一组完整核对项。公共请求包含 request_id、service_instance_id，以及：

| 字段 | 规则 |
|---|---|
| expected_reconciliation_version | 当前核对单版本 |
| expected_device_state_version | 当前设备依赖状态版本 |
| expected_task_version | 有关联的未结束任务时必填 |
| observations | 核对项数组。分步登记时非空；采集证据或仅关闭上述已结算的中断案例时为空；其他结案提交所需声明 |
| finalize | 可省略。取 `true` 时请求按当前核对单条件结案 |
| refresh_evidence | 可省略。取 `true` 时采集设备证据，此时省略 `finalize`，`observations` 为空 |
| system_state_event_id | 滴定加液段故障结案使用核对单当前有效的系统状态证据 |
| reason | 本次提交说明 |
| authorization_source | 用户授权依据 |

一次提交原子校验并保存全部项。保存成功增加核对单版本。更新设备状态参考或证据时也增加 device_state_version。关联任务的待处理事项变化时增加 task_version。

停机查询、参考建立或其他操作改变依赖时，服务使受影响项失效并更新缺失清单。局部提交可保存证据，全部必需项满足后才完成核对单。

最后一次提交必须重新检查无在途运动、无未处理发送提交、设备观测有效及权威日志可用。完成提交统一保存核对结果、新状态、故障影响处置及原锁定任务的 failed 终态。

仍有缺失项时返回 remaining_items。全部完成时返回 resolved、设备状态版本、原任务终态及允许的新操作。写接口遵守公共受理与结果分离规则。

分步登记和结案采用同一请求边界。`historical_effect` 的人工声明使用空 `evidence_ids`；`stopped` 使用一个当前有效的 HALT 终态事件标识。双板停止须在本服务实例与通信纪元内确认，并晚于影响该核对范围的设备操作。设备依据变化后，关联核对项须重新提交。模拟服务的[核对与结案规则](<../../shared-service/docs/spec/state-projection-commits.md>)另行规定。

## 当前状态与历史量

目标管声明液量受固定布局容量约束。source_stock 核对同时结算来源的未知占用并保留历史量未知事实。内部数值检查使用[数值契约](<numeric-contract.md>)。

核对可解除当前主机的未知影响阻塞，完成原任务处置。Pico 故障解除、参考和运动许可仍需满足已验证的 AT1 条件。resolved 不表示设备自动取得运动许可。

`refresh_evidence: true` 使用当前版本并提交空 `observations`。系统状态证据依赖本实例、本通信纪元的双板停止确认，系统空闲时返回 `system_state_event_id`。当前核对单缺停止证据且 Pico 无在途命令时，管理端可明确增加 `confirm_stop: true` 授权停止两板。服务复读时使用当前系统版本发送无活动目标 HALT，核实停止后采集系统状态。已有有效停止证据时仅采集系统状态。后续结案使用当前仍有效的证据。移动、排液、回零和清洗分别使用自己的授权流程。

原段未知量继续显示为未知，并通过 resolved_by 指向核对单。人工声明供新任务使用，不重算旧任务预算或伪造旧段结果。

## 已知滴定余液

人工处置模式（含旧任务）已确认终点且仅因可信余液普通暂停时，管理用途或 MCP 用途可在取得用户明确授权后，通过 `POST /v1/tasks/{task_id}/resume` 声明现场已处置余液并继续收尾。请求使用当前服务实例、请求 ID、`expected_task_version`、`expected_plan_revision` 和 `pause_id`，附 `residue_disposition`。其中 `endpoint_event_id` 指向本动作已保存终点，`expected_device_state_version` 匹配当前设备状态，`syringe_volume_ml=0` 声明针筒已空，`syringe_position_steps` 确认注射泵位置，`note` 记录现场处置。调用方从任务进度和设备状态取得这些依据。

服务先核对暂停身份、终点、设备版本、已知余液及停止依据。任务须无在途单元和未结算预留，设备须无未决影响。声明的实际泵位须在行程内，且能容纳下一次配置的清洗取液。拒绝时指出需要复读的原任务终点事件、设备版本、停稳与余液依据或声明位置，给出相应处置入口。锁定暂停仍按原任务的问题处置流程处理。

若人工清空改变了泵位置，服务依本次授权在普通暂停下撤销运动许可，用当前资源版本执行 `REF SYRINGE`，读取并保存 `STATE SYRINGE` 核实实际声明位置和停止状态，再确认运动许可。参考声明不移动泵，不重置板端软件计数。参考或许可未确认时维持暂停，操作人须依据当前设备状态重新提交。设备与声明位置已一致且运动许可有效时可直接使用当前可信依据。

完成确认后，服务在同一业务提交保存人工依据、空针筒状态和收尾进度，保留来源库存、滴定预算及已确认交付量。该恢复不再开启加液窗口。未知执行量按故障核对单处理。

## 已知滴加余液

滴加已完成全部交付、需执行后置清洗且仅因已知余液普通暂停时，管理用途或 MCP 用途取得用户现场确认和明确授权后，沿用 `POST /v1/tasks/{task_id}/resume`。请求携带当前实例、请求 ID、任务版本、计划修订和暂停标识。滴加的 `residue_disposition` 携带当前 `action_id`、`authorization_source`、`expected_device_state_version`、`syringe_volume_ml=0`、实际 `syringe_position_steps` 及现场说明 `note`。授权来源和说明均须有内容。

服务核对当前动作、暂停身份、设备版本和可信停止依据，并按[余液参考确认](#已知滴定余液)核对声明泵位及后置清洗所需行程。版本冲突、授权失效或参考核对失败时保留暂停。同一业务提交记录声明、授权身份、已确认的针筒状态和恢复进度。刷盘后从同一后置清洗节点继续，沿用原动作的交付量、预算和库存。重复提交相同请求返回已有结果。

## 重启与损坏

正常服务重启后也需重新核对现场。本次设备证据或明确人工确认满足条件后，才开放依赖该状态的运动。服务不自动回零或排液。

记录损坏、必要段缺失或格式不兼容属于存储恢复问题。人工现场声明不能替代日志完整性验证，不能据此跳过损坏区域。格式迁移使用[持久化规则](<../../shared-service/docs/spec/persistence-and-recovery.md>)。

## 验收

- MCP 与 management 可提交，vision 无写权限。
- 部分核对保存并返回缺失项，旧版本提交返回冲突。
- 新操作使受影响依据失效，最终提交重新检查全部条件。
- 人工余液可供新任务复用，历史未知量保留原事实。
- 最后核对与原锁定任务结束采用同一提交。
- interrupted 任务保持终态，核对单解决后只允许新任务。
- 正常重启也要求现场核对，日志损坏不能靠现场声明绕过。
