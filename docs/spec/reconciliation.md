# 设备人工核对与恢复

## 目标与权限

人工核对建立可供新任务使用的当前设备状态。MCP 与 management 用途均可提交，vision 只读取当前协作所需的处置摘要。调用方先取得用户给出的现场结果与明确授权。

故障中断、超时、结果未知及服务重启后的原任务保持不可续跑。全部故障影响处置完成时，服务一并将原锁定暂停任务标为 failed，释放实验名额。已经进入 interrupted 等终态的任务保持原终态。

核对结果、原执行事实和新任务分别关联。人工确认不能把未知历史执行量改成 0，也不能把原请求量补写成确认交付量。

## 核对案例

同一设备同时维护一个 open 核对案例，使用 reconciliation_id 和 version 控制并发。案例关联受影响操作与任务。新增故障影响并入当前案例，依赖依据变化时增加案例版本。

GET /v1/reconciliations 使用 scope=open、resolved 或 all，默认 open，支持 limit、cursor 分页。GET /v1/reconciliations/{reconciliation_id} 提供：

- 标识、版本、当前 service_instance_id 与 open 或 resolved 状态。
- 原因、关联任务、原请求、设备操作及日志位置。
- 新鲜设备观测、旧候选状态与各自依据。
- 所需核对项、已提交项、仍缺失项和失效原因。
- 当前允许操作、设备阻塞原因和任务处置结果。

案例中的旧物理状态只作为候选。服务重启后，案例和人工记录可以重建，物理依据需要再次核对。

M1 模拟案例的查询从已发布的设备未决影响、来源占用、锁定暂停和中断任务构建。案例 ID 使用首次出现这些条件的已刷盘事件 ID，案例版本随相关设备、库存或任务状态更新。案例记录保留原操作标识和可核对的意图事件关联。CLI 使用 `reconciliation get --runtime <目录>` 获取当前案例列表，提供 `--reconciliation-id <UUID>` 读取详情。查询接口由 MCP 和 management 用途调用。

## 核对范围与依据

服务按受影响资源生成必需项，覆盖停机状态、轴参考、阀位、针筒余量与来源。未受影响的资源不扩大核对范围。服务重启时，依赖旧物理状态的资源均需重新验证。

停机需由已验证的新鲜设备证据确认。人工轴参考沿用设备支持的显式参考方式。余液允许人工声明，声明来源应解析到当前有效布局；布局不匹配时重新选择并确认。

| 核对项 kind | value | 依据要求 |
|---|---|---|
| stopped | resource_id、stopped=true | 已验证设备观测的 evidence_id |
| axis_reference | resource_id、position、coordinate_unit、reference_id | 当前设备参考或明确人工参考 |
| valve_state | resource_id、state | 已验证观测或现场人工确认 |
| syringe_contents | resource_id、volume_ml、source | 人工声明或当前可验证记录 |
| target_contents | target_id、declared_current_volume_ml | 需要确定当前目标管液量时的人工声明 |
| source_stock | source_id、batch_id、declared_volume_ml | 对未知来源吸液影响的现场库存声明 |
| historical_effect | operation_id、disposition、note | 对无法重建的历史影响明确处置 |

source 为当前布局的来源标识；空针筒使用 null。volume_ml=0 表示已确认空，正量需要已知来源才可复用。不能确认来源时先保留来源未知，再明确处置液体。

每项保存 basis、evidence_ids、note 和观察时间。basis 使用 device_verified 或 operator_declared。人工声明保存授权来源，不标为传感器实测。

historical_effect 的 disposition 使用 measured、operator_accounted 或 unreconstructable_acknowledged。measured 需要独立测量证据。无法重建时保留历史量为 null，记录现场处置与用户确认；新状态不依赖该未知量。

## 分步提交

POST /v1/reconciliations/{reconciliation_id}/observations 提交一组完整核对项。公共请求包含 request_id、service_instance_id，以及：

| 字段 | 规则 |
|---|---|
| expected_reconciliation_version | 当前案例版本 |
| expected_device_state_version | 当前设备依赖状态版本 |
| expected_task_version | 有关联的未结束任务时必填 |
| observations | 严格类型的核对项数组。登记时非空，结案时包含本次提交的声明项 |
| finalize | 可省略。取 `true` 时请求按当前案例条件结案 |
| refresh_evidence | 可省略。取 `true` 时采集设备证据，此时省略 `finalize`，`observations` 为空 |
| system_state_event_id | 模拟滴定加液段故障结案时必填，须为案例当前有效的系统状态证据 |
| reason | 本次提交说明 |
| authorization_source | 用户授权依据 |

一次提交原子校验并保存全部项。保存成功增加案例版本。更新设备候选或信任依据时也增加 device_state_version。关联任务的待处置事项变化时增加 task_version。

停机查询、参考建立或其他操作改变依赖时，服务使受影响项失效并更新缺失清单。局部提交可保存证据，全部必需项满足后才完成案例。

最后一次提交必须重新检查无在途运动、无未处理发送提交、设备观测有效及权威日志可用。完成提交统一保存核对结果、新状态、故障影响处置及原锁定任务的 failed 终态。

仍有缺失项时返回 remaining_items。全部完成时返回 resolved、设备状态版本、原任务终态及允许的新操作。写接口遵守公共受理与结果分离规则。

模拟服务的分步登记按案例版本、设备状态版本和关联的未结束任务版本校验整批。同一批内每个核对项提交一次。案例保存已登记的观测和事件标识，从 `remaining_items` 移除当前有效的核对项。

| 核对项 | 模拟服务接受的依据 |
|---|---|
| `historical_effect` | `operator_declared`，处置为 `operator_accounted` 或 `unreconstructable_acknowledged`。提供 `operation_id`、`disposition`、`observed_at`、`note` 和空 `evidence_ids`。 |
| `stopped` | `device_verified`。提供 `resource_id`、`stopped: true`、`observed_at`、`note` 和一个 HALT 终态事件 ID。服务核对当前实例和通信代次、已有发送意图与登记、两块控制板均已确认停止，以及该终态晚于本案例发出的影响操作。 |

存在未决运动影响时，受影响资源需要本次核对的停机证据。案例详情提供当前可引用的停机事件 ID。设备状态版本改变或服务重启后，原停机核对项保留为历史，待核对列表重新列出该资源。分步登记更新案例版本，设备与任务继续锁定。

模拟结案使用 `finalize: true`，携带当前案例版本、设备状态版本、说明和用户授权来源。已解决案例可按 ID 读取，也可从 `resolved` 或 `all` 分页查询。

| 案例 | 结案条件与效果 |
|---|---|
| 纯等待中断 | 提交空 `observations`。所有关联任务均为纯等待 `interrupted`，且无在途单元、任务预算或库存预留、关联操作及待核对影响。刷盘后增加案例版本并释放实验名额。 |
| 单独库存占用 | 案例只包含库存预留，无关联任务或设备未决影响。每个来源提交 `source_stock`、`source_id`、`batch_id`、`declared_volume_ml`、`operator_declared` 依据、时间、说明及空 `evidence_ids`。服务检查来源和批次匹配、来源有效，以及体积在布局容量内。一次提交发布案例终态、当前库存及预留释放。声明只建立当前库存依据。 |

模拟滴定加液段故障可在原设备会话内结案。案例须关联一个锁定暂停任务和一段未知加液。调用方先登记历史影响及针筒泵停机，采集当前系统状态，再提交 `finalize: true`、当前 `system_state_event_id` 和以下现场声明。

| 核对项 | 结案声明 |
|---|---|
| `axis_reference` | 针筒泵 `resource_id=SYRINGE`，`reference_disposition=reestablish_before_motion`，确认后续运动前重建参考。 |
| `syringe_contents` | `resource_id=SYRINGE`，`volume_ml=0`，`source=null`，确认针筒已空。 |
| `target_contents` | 受影响的 `tube_id` 及 `declared_current_volume_ml`，体积须符合固定布局容量。 |

三项均使用 `operator_declared`、观测时间、说明及空 `evidence_ids`。服务复核系统空闲证据、任务版本、关联操作及库存。一次刷盘发布空针筒声明、轴参考失效、受影响目标管声明、预留释放、原任务 `failed` 和案例终态。确认用量沿用原记录，原执行事件通过案例的 `operations[].resolved_by` 关联本次处置。当前设备会话保留停止门禁。正常重启后，由模拟设备准备流程按实际状态建立运行条件。

全部结案使用可写且已恢复的权威日志。纯等待保留原 `interrupted` 终态。库存及现场声明引用本次核对事件作为当前依据。

`reconciliation_committed` 保存调用用途、请求标识和完整提交内容。重放按记录中的操作还原登记或结案。库存结案使用初始化日志固定的来源布局、当时的库存版本和声明，得到与在线提交一致的新库存。服务在刷盘后一次发布本条记录的全部变化。案例详情返回登记项对应的事件标识。CLI 使用 `reconciliation submit --runtime <目录> --reconciliation-id <UUID> --service-instance-id <UUID> --request-id <UUID> --observations <JSON 文件>`，文件包含上述核对字段。

## 当前状态与历史量

针筒人工余量需要符合容量和参考行程，目标管液量需要符合布局容量。source_stock 核对同时结算来源的未知占用并保留历史量未知事实。内部数值检查使用[数值契约](<numeric-contract.md>)。

核对可解除当前主机的未知影响阻塞，完成原任务处置。Pico 故障解除、参考和运动许可仍需满足已验证的 AT1 条件。resolved 不表示设备自动取得运动许可。

人工核对可采集当前模拟设备的原始 `STATE SYSTEM` 证据。调用方在核对提交中提供 `refresh_evidence: true`、空 `observations` 和当前版本，服务沿用核对权限、用户授权与请求去重。开放案例必须已有本实例、本通信代次的双板停止证据。采集将发送意图、登记及原始状态观测写入权威日志，保持案例、原任务和设备业务状态。无设备会话、停止证据失效或系统仍有在途操作时返回错误。案例详情提供满足条件的 `system_state_event_id`。需要移动、排液、回零或清洗时，使用各自的设备操作与授权流程。

原段未知量继续显示为未知，并通过 resolved_by 指向案例。人工声明供新任务使用，不重算旧任务预算或伪造旧段结果。

## 重启与损坏

正常服务重启后也需重新核对现场。新鲜设备证据或明确人工确认满足条件后，才开放依赖该状态的运动。服务不自动回零或排液。

记录损坏、必要段缺失或格式不兼容属于存储恢复问题。人工现场声明不能替代日志完整性验证，不能据此跳过损坏区域。格式迁移使用[持久化规则](<../../shared-service/docs/spec/persistence.md>)。

## 验收

- MCP 与 management 可提交，vision 无写权限。
- 部分核对保存并返回缺失项，旧版本提交返回冲突。
- 新操作使受影响依据失效，最终提交重新检查全部条件。
- 人工余液可供新任务复用，历史未知量保留原事实。
- 最后核对与原锁定任务结束采用同一提交。
- interrupted 任务保持终态，案例解决后只允许新任务。
- 正常重启也要求现场核对，日志损坏不能靠现场声明绕过。
