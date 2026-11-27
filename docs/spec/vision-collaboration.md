# 视觉滴定协作与预算

## 职责与范围

C# 视觉端持续读取摄像头并更新目标流速。C# 分段适配器把流速与时长转换为有限体积请求，异步等待一段完成后再生成下一段。

共享服务负责机械编排、体积量化、预算与执行记录。清洗、取液、目标定位和补取由服务执行。MCP 底层接口继续使用固件原生语义。

接口封装见[客户端 API](<client-api.md>)，数值见[数值契约](<numeric-contract.md>)。C# 方法与状态映射见[泵接口兼容](<csharp-pump-compatibility.md>)。设备停止遵守[AT1](<pico-protocol.md>)与[操作及停止契约](<at1-control.md>)。

## 滴定步骤与视觉运行

一条滴定动作对应一次完整的 C# 滴定运行。运行可包含多个内部终点策略，全部内部终点完成后才上报本步骤完成。内部策略切换共用本步预算。

每个滴定步骤建立独立 vision_session_id。同时只绑定一个视觉 WS 连接。连接身份由服务记录，其他连接不能提交本步骤的加液段或结论。

同一步的预算修订保持动作身份和历史用量。服务用 task_id、action_id 和 plan_revision 关联记录。action_id 在该任务的原动作位置保持稳定，不因预算修订更换。

Agent 先创建[视觉项目资源](<vision-projects.md>)，滴定动作引用固定版本。步骤准备时服务绑定空闲可用连接；没有已连接视觉程序时启动 C#。已连接但被其他项目占用时暂停等待人工处理。服务交付项目并有界等待加载就绪。失败或超时后暂停任务。已绑定连接失效后不自动换用其他连接继续加液。

## 上下文与就绪

视觉上下文至少提供：

- task_id、action_id、action_index 和 plan_revision。
- vision_session_id 和本次绑定的连接标识。
- 目标管、协作所需布局与当前机械阶段。
- 固定项目 ID、版本、内容哈希与加载配置。
- 当前预算、已用量、预留量和可执行额度。
- 针筒容量、余量已知性及当前名义余量。
- 当前允许的操作和待处理原因。

服务完成目标位置与液路准备后发布机械就绪。dose_epoch 标识一次加液窗口。受理一段即消费该窗口，完成后重新允许下一段时发布新值。补取、暂停、预算修订和受控急刹也关闭旧窗口。

段结果（`segment_completed` 或 `brake_completed`）在可继续加液时直接内嵌下一窗口 `next_window`（含新 `dose_epoch`、`progress_seq`、`budget_nl`、`used_steps`、`reserved_steps`），不增加逐段往返。停止请求使用原目标段的窗口标识，目标仍在途时不要求窗口继续开放。

加液请求携带当前窗口。旧机械请求不能改写上下文后重发。已登记重复请求先返回原处理记录，不因此产生新的运动。

摄像头推理在滴定期间持续运行，补取期间继续更新目标流速。机械重新就绪后，C# 使用当前最新速度生成新段。服务不要求额外的一次逐帧判断往返。

终点结论关联本步骤、当前计划修订及有效视觉绑定。目标拍摄依据和模型就绪声明仍需有效。结论不以加液窗口为范围，因而可在补取或普通暂停期间更新。更换目标、修订或绑定后，旧上下文的结论不能推进当前步骤。

## 体积请求

C# 提交有限体积 `volume_ml` 和可选正流速 `target_flow_ml_min`（mL/min）。服务用任务固定的体积标定换算脉冲/秒，再除以每度对应的脉冲数，四舍五入为整数 °/s，并限定在轴配置与 36–7200 °/s 的交集内。省略流速时在同一范围内使用配置默认角速度。交集为空时拒绝该段。速度标定优先级见[服务配置](../../shared-service/docs/spec/runtime-and-discovery.md)。

Pico 登记回执保存后，`segment_registered` 携带 binding、request_id、logical_operation_id、dose_epoch、命令中的 `speed_raw`（°/s）及按同一组系数反算的 `applied_flow_ml_min`（mL/min）。视觉端仅显示当前段已下发的角速度与折算流速。等待登记、暂停、补取、结束或断连期间清除活动速度。计量仍以确认脉冲为准。

volume_ml 为正 JSON 数字，遵守 1 nl 输入步长。C# 适配器生成满足该步长的请求，低于一个可执行脉冲的正请求由服务拒绝。

每个步骤最多一个未完成的视觉加液段，包括等待发送或正在执行的段。C# 收到完成结果后才生成新段，服务不预收下一段形成旧速度队列。

服务校验以下条件：

1. 认证用途、绑定连接与服务实例有效。
2. 步骤、修订和 dose_epoch 匹配。
3. 任务及当前机械阶段允许加液。
4. 体积和量化结果有效。
5. 请求满足设备普通行程、容量、速度与期限限制。
6. 量化后的名义量不超过剩余预算。

服务不增加视觉专用的单段用量或期限上限。C# 负责微分段大小与发送节奏。

超过预算但仍有可执行额度时，整段拒绝，不修改脉冲后执行。结果用 max_available_volume_ml 返回可用体积。计量的单位与 volume_ml 一致。

max_available_volume_ml 对应当前可执行的名义量。标定比例导致该量不满足输入步长时，同时提供可重新提交的 suggested_volume_ml。建议值量化后的执行量必须在额度内，精确判断见[数值契约](<numeric-contract.md>)。

一个请求超过针筒单次容量时按普通限制拒绝。预算仍可用时，不因请求量过大自动暂停任务。

## 预算预留与确认

服务以任务固定标定比例计算整数脉冲和名义量，内部比较保持精确。当前可用预算等于有效预算减去已用量与预留量。

受理加液段时预留该段的名义量。设备完整完成后，预留转为已用。受控急刹成功时，按确认执行量转已用，并释放未执行量的预留。

能够证明未发送，或设备明确拒绝且无运动时，释放对应预留。结果未知或停止未确认时保留占用并锁定，不能把未知量记为 0。

只有向实验目标管排出的确认量进入滴定已用预算。补取、清洗及向废液位排放分别记账。取满针筒不增加目标管预算。

每段结束的结果提供：

| 字段 | 含义 |
|---|---|
| request_id | 本次有限加液请求 |
| logical_operation_id | C# 一次逻辑泵运行的关联标识 |
| outcome | 完整完成、受控急刹、明确未发送、拒绝或未知 |
| requested_volume_ml | 原请求体积 |
| sent_steps | 实际下发的有符号脉冲 |
| confirmed_steps | 已确认执行脉冲，未知为 null |
| confirmed_nominal_volume_ml | 已确认名义体积，未知为 null |
| calibration_version | 本次固定的标定版本 |
| step_confirmed_volume_ml | 本步累计已确认目标管加液量 |
| budget_reserved_ml | 当前保留的预算占用 |
| progress_seq | 本结果对应的任务进度位置 |

量值同时保留脉冲与标定对，作为精确重建依据。JSON 量值供 C# 使用，服务预算不使用客户端浮点累计结果。名义量不标为实测液量。

请求查询、结果重发和急刹回执可以引用同一段结果。C# 按段标识去重，按进度位置更新累计量，不能重复累加或用旧快照回退。

## 自动补取与披露

滴定开始和需要补取时，服务复用可信同来源同批余液，在已知来源库存、容量和行程内尽量取满。补取量不受目标管剩余预算限制，确认吸入量扣来源库存。无法满足当前段时普通暂停，补充后明确恢复。规则见[来源库存](<lab-data.md>)。

下一段超过当前可信余量、但本身未超过设备容量和预算时，该段暂不成为设备加液单元。服务开始补取流程，不保留待补取后执行的旧速度请求。

服务对请求的处理与对加液段的受理分别表达。已经登记并触发补取的请求保留处理记录，segment_accepted=false。重复请求不能重复启动补取。

补取使用显式节点，披露下列信息：

- 补取开始及关联步骤。
- 当前机械阶段，包括抬针、来源定位、取液和返回目标。
- 已确认的吸入名义量与针筒余量。
- 补取完成及新的机械就绪上下文。
- 失败、未知或需要人工处置的原因。

补取期间 C# 冻结剩余逻辑运行时长，原异步运行调用继续等待。摄像头与速度推理持续运行。返回目标并就绪后，C# 以最新速度生成新段。

C# 自动队列移除自行补取的分支。服务在补取时不伪装成向目标管交付液体。

## 受控急刹

WS 提供关联当前加液请求的受控急刹。StopCommand 和自然终点均采用该能力。停止请求走优先控制分派，不排在普通运动描述之后。

急刹先阻止后续加液。能够证明未发送的段直接撤回，执行量为 0，并释放预留。已进入发送提交的段保留发送事实，按停止流程核对。

受控急刹成功必须满足：

- 目标与当前受管步骤及单泵单元匹配。
- 停止状态取得本次会话已验证的确认。
- 本段执行量可从已验证的计数依据确定。
- 参考、阀路和资源状态仍有效。
- 本段及控制请求没有通信故障或未知结果。
- 停止结果、用量、预算和进度已提交。

成功后结束原段，按确认名义量记账。不补发原段余量，C# 可按最新判断提交新段。每个目标段只产生一次停止结论和一次计量提交。

急刹对未受理请求也建立取消边界。停止确认后，旧窗口中尚未完成受理或发送的请求不能后来启动。迟到急刹必须匹配原目标，不能停止后续新段。

暂停请求处理中确认的终点也按急刹规则处理在途泵操作。补取期间确认最终终点时，服务停止后续补取，并核对当前泵操作；取液量与目标管交付量分开保存。

受控急刹不同于故障 HALT。停止或执行量无法确认时保持故障锁定，原任务不能原位续跑。故障中断、超时、失联与重启限制仍生效。

原代码只有全板 STOP、状态及累计脉冲查询，停止应答与计数语义仍[待验证](<../../firmware/docs/spec/peripheral-hardware.md#接收格式与可查询信息>)。ABORT 的报文编码、许可转换、结果缓存与存储故障停止见[AT1 停止契约](<at1-control.md>)。实机验证通过后才能开放急刹后的继续能力。

停止请求到下发、下发到停机确认分别计时。连续编号确认、同步、UART 帧边界和持久化等待仍需纳入期限，不能仅以 WS 收到请求作为停车完成。

## 终点与余液

C# 显式报告整次运行自然完成。中间终点切换不结束本步，不清零服务累计量。

收到有效最终结论后，服务撤回未发送段，并对在途泵请求受控急刹。停止与名义量确认后保留终点事实，后续不再加液或补取。相同上下文后到的仍需加液结论不能撤销已确认终点。

针筒仍有已知余液时保留并暂停等待人工处理。普通恢复保留终点事实，不重复滴定。未知量或未知停止状态继续锁定。

## 预算边界与持续等待

预算没有可执行额度且终点未上报时，服务停止接收新段。全部在途段与预留结算后，服务进入有界最终判断等待。额度小于最小可执行请求时也属于该边界。

服务生成 final_review_id，关联最后确认的 progress_seq 和判断期限。C# 持续推理，以该次请求之后的新判断回应；更早的仍需加液结论不能代替本轮判断。

确认完成时走终点收尾。确认仍需加液，或最终判断等待超时时，任务因 BUDGET_EXHAUSTED 暂停。超时保留 final_review_timeout 原因，不推断视觉已经确认仍需加液。

预算仍可用、连接与心跳正常时，服务允许 C# 持续等待，不设置按无新加液时长触发的暂停。用户可暂停或取消。

普通暂停时，有效新终点可更新待处理事项，但不自动推进任务。更新增加 task_version，并更换当前暂停处置点的 pause_id。旧预算修订请求因此冲突。已确认终点的步骤无需为继续滴定追加预算。

执行故障或未知结果不能因新视觉结论解除锁定。

## 连接健康与异常

服务检查 WS 连接和应用心跳。C# 主动报告摄像头、推理或控制流程异常。推理序号用于关联消息。视觉结果是否仍适用由 C# 判断。

C# 在线且主动报告不可用时，服务阻止新段，等待当前有限段完成并记账，再暂停。C# 显式请求急刹时走受控急刹路径。

仍需视觉控制时，连接断开或应用心跳超时按视觉失联处理：请求故障 HALT 并暂停。确有故障中断、超时或未知结果时，原任务禁止原位续跑。没有受影响在途单元时，仍需重新绑定及明确恢复。

最终终点已确认后，服务独立完成已发起的停止核对与收尾，不再给本步开放加液窗口。停止确认失败或量未知仍保持锁定。

## WS 业务操作

业务消息使用[公共请求封装](<client-api.md>)，每次写入携带 request_id 和 service_instance_id。受管滴定写入需匹配有效绑定。应用就绪可在绑定前声明，独立泵接口见[C# 兼容](<csharp-pump-compatibility.md#独立泵运行的-ws-操作后续范围>)。

| operation | 业务 payload |
|---|---|
| vision_ready | vision_session_id、plan_revision、vision_project_id、vision_project_version、project_hash、camera_ready、model_ready；本机直连相机就绪时回传 camera_device_key，见[摄像头契约](usb-cameras.md) |
| titration_segment | vision_session_id、plan_revision、dose_epoch、logical_operation_id、volume_ml、可选 target_flow_ml_min |
| brake_segment | vision_session_id、plan_revision、dose_epoch、target_request_id |
| stop_titration_run | vision_session_id、plan_revision、logical_operation_id、dose_epoch、target_request_id；当前逻辑泵运行无在途段时，后两项为 null |
| vision_completed | vision_session_id、plan_revision、reason=all_endpoints_completed。答复最终判断时附 final_review_id |
| vision_needs_more | vision_session_id、plan_revision、final_review_id |
| vision_unavailable | vision_session_id、plan_revision、reason、可选 details |
| vision_result | 绑定与项目身份、当前进度位置和[终点观察](<vision-projects.md#结构化结果与产物>)。服务持久化后返回 vision_result_recorded，携带 request_id、event_id 和 progress_seq |
| vision_artifact | 按[产物登记](vision-projects.md#结构化结果与产物)上报当前绑定的文件状态与完整性依据。服务刷盘后返回 vision_artifact_recorded |

`brake_segment` 结束原段。`stop_titration_run` 还封闭本次逻辑泵运行的 ID，当前绑定拒绝该 ID 的后续加液请求。分段停止需匹配原轮次、原请求和逻辑运行。结束逻辑泵运行不改变管理端的任务暂停或取消状态。停止确认沿用 `brake_completed`，包含原段已确认执行脉冲与持久化事件 ID。无在途段的逻辑停止返回本次停止已登记，原动力状态与已结算计量保持有效。

`vision_needs_more` 只响应当前最终判断请求。`vision_completed` 缺少 `final_review_id` 时表示提前自然终点。该结论针对当前视觉运行，内部终点切换由 C# 处理，服务始终使用同一动作预算。接受自然终点后禁止新段和补取，在途排液采用受控急刹。已可靠结算后保存终点并进入剩余液量检查。

`vision_unavailable` 的 reason 使用 `camera_error`、`inference_error`、`controller_error` 或 `operator_stop`。可选 `details` 最多 4096 字符。接受后关闭新段入口，已开始的有限段继续至已确认边界，再写入普通暂停。不具备确认结算依据时按设备故障处理。连接失联由服务独立检测。

提前自然终点与主动不可用保存后发送 `vision_control_recorded`，回显 `request_id`、`event_id` 和 `progress_seq`。该回执确认本次结论或暂停已保存。它与后置清洗或任务完成分别表达。

application heartbeat 属于连接维护，不登记实验写请求。连接维护仍关联当前实例与事件流。

服务事件至少包括 context、mechanical_ready、refill_started、refill_progress、refill_completed、segment_completed、brake_completed、final_review_required 和 intervention_changed。事件携带权限范围内的上下文和进度位置。

单独的设备原生命令接口继续存在。C# 受管滴定请求不能省略上下文作为普通原生命令绕过本步预算。其他客户端操作使任务依赖失效时，遵守共享服务的暂停规则。

## 人工预算修订

修订字段为：

- task_id、service_instance_id、request_id。
- expected_task_version、expected_plan_revision、pause_id。
- declared_current_volume_ml、additional_budget_ml。
- reason、authorization_source。
- resume_after_revision，默认 false。

状态、液量与容量约束见[人工预算修订](<plan-contract.md#人工预算修订>)。修订前无在途段和未解决预留，原任务没有故障中断或未知单元。

resume_after_revision=false 时只提交修订并保持暂停。预算问题已解决后可明确恢复。true 时先检查修订与恢复的全部条件，再作为一次操作提交；恢复检查失败则不追加预算。

修订不重置累计已用量。新修订关闭旧加液窗口，发布新上下文。C# 持续推理，恢复后使用当前最新速度。

## 验收范围

验收覆盖：

- 单步骤绑定、跨步骤与旧修订消息拒绝。
- 多内部终点共用预算，自然完成和人工停止分开。
- 一段在途、超预算拒绝及同单位可用量。
- 满针筒补取、阶段披露与逻辑计时冻结。
- 全量完成、受控急刹、未发送、拒绝和未知的计量。
- 未受理请求的急刹取消边界，迟到停止不影响新段。
- 最后额度后的最终判断、普通暂停中的终点更新。
- 视觉主动异常、心跳失联与设备通信故障的不同处置。
- 修订保持暂停、显式合并继续与并发版本冲突。

启动及软件期限见[服务配置](<../../shared-service/docs/spec/runtime-and-discovery.md>)，项目加载与结果见[项目契约](<vision-projects.md>)。记录采用[执行记录](<../../shared-service/docs/spec/persistence-and-recovery.md>)。ABORT 编码见[停止契约](<at1-control.md>)，硬件能力按实测结果开放。
