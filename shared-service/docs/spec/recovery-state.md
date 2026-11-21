# 模拟恢复状态候选

## 范围与接口

prepareSimulationRecovery 接收同一已验证前缀中的设备、任务和库存，生成完整实体替换候选。恢复覆盖模拟任务的中断、旧物理依据失效、执行单元中的来源影响及滴定窗口关闭。输入包含 recovery_event_id、now_ms、device、tasks、inventories。

恢复输入 Schema 位于 contracts 的内部模型中，不加入客户端消息集合。应用层只引用模型与公共校验器。恢复上下文在入口验证闭合 Schema、实体身份与唯一性，再复制并冻结输入。

now_ms 使用四位年份内的安全整数毫秒。版本达到安全整数上限时拒绝构造。候选包含 recovery_event_id、recovered_at、changes、interrupted_task_ids 和 unresolved_operation_ids。changes 依次保存设备、按 ID 排序的任务及库存。

候选只表达状态转换。调用方负责绑定已验证发布前缀和本次恢复记录。recovery_event_id 必须是随后恢复记录的实际 event_id。恢复记录按下述提交规则写入。可写状态装载和核对案例由后续启动装配接入。

## 任务

accepted、running、pausing、paused 和 cancelling 转为 interrupted。每项增加存储 version 和 task_version。progress_seq、plan_revision、固定计划、预算、取消意图和在途单元保持原值。动作进度保留，滴定的非空dose_epoch置null，关闭旧加液窗口；active_segment及其原窗口身份、确认量和占用继续保留以供核对。暂停原因和待处置项保留，allowed_operations 清空。

updated_at 和 finished_at 使用 now_ms 与原 updated_at 中较晚的时刻。终态任务保持原值，不生成任务替换。保留在途单元用于关联未决操作，不能作为重新派发依据。

## 设备

恢复增加存储 version、device_state_version 和 liquid_path.version。通信改为 unsynced，communication_generation、protocol_state_version、platform_version 和 mode 清空。资源 resource_version 与阀 valve_version 清空，counter_source 改为 UNKNOWN。

armed、资源参考与位置、板位置、停止状态、能力、针筒内容和阀输出均转换为 unknown。旧 known 值及其依据保存在 candidate，原因使用 recovery_required。已有 unknown 的原因和候选保持原值。各项更新主机设备版本，并追加恢复事件 ID。

液路的跳过依据清空。last_source 和 last_completed_action 作为历史记录保留。invalidated_by 保存本次恢复事件与 recovery_required，operation_id 为空。液路汇总变为 unknown。

unresolved_effects 合并原设备、库存及本次中断任务在途单元的操作 ID，去重后排序。终态中的历史单元不重新引入操作；未解决影响由原 unresolved_effects 保留。

## 库存与预留

本次中断任务的在途成员中，aspirate、transfer 属于来源库存影响。上下文按 source_id 关联库存并记录 operation_id，来源缺失时拒绝构造。其他成员不增加来源库存影响。

具备以下任一条件的库存生成替换。

- 存在上述在途来源影响。
- 原 reserved 大于 0。
- 已有 unresolved_effects。

替换增加存储 version。remaining 变为 null，原已知余额、批次及依据保存在 candidate。已有 unknown 的原因和候选保持原值。reserved 保持原值，原未知影响与本次关联操作取并集。device_state_version 更新为本次主机设备版本。

其余库存保持原值。恢复不补算确认量，不释放预留，也不扣除预算。

## 恢复记录与业务提交

SimulationBusinessCommit 和 SimulationBusinessRecord 增加 recovery_committed。记录使用闭合 Schema，correlation 包含本次独立 operation_id。input_event_ids 与 settlement_keys 均为空，changes 为非空更新集合，expected_version 为正数。

payload 保存 operation=recover、mock=true、recovery_event_id、now_ms、recovered_at、previous_boundary、interrupted_task_ids 和 unresolved_operation_ids。previous_boundary 包含 record_seq 与 record_hash。候选的时刻、全部替换及两类 ID 列表由已提交实体重算并逐项比对，不能遗漏或增加变更。当前模拟状态必须包含且只包含一个设备。

恢复记录沿用调用方预分配的 recovery_event_id，不消耗普通事件 ID 生成器。日志校验器要求外壳 event_id 与该 ID 相等，外壳序号为前驱序号加 1，prev_record_hash 等于声明前驱哈希。写入和重放使用同一验证器。

CommitSnapshot 增加可空 record_identity，保存恢复事件 ID 及前驱。入队校验只使用该声明构造校验外壳，不读取实时前驱。出队完成业务匹配后，append 在首个 await 前核对当前边界。边界变化时返回 rejected，保留原实体及文件，不冻结仍健康的写入器。普通提交与事实保留原事件 ID 分配方式。

同 commit_id、同内容先返回原回执，不因旧前驱被拒绝。不同内容继续返回身份冲突。首次恢复提交只在 append 与 sync 均成功后发布全部实体和提交索引。同步失败时原实体保持原值，写入器沿用现有故障冻结与不确定结果。

重放增加静态恢复处理器。处理器在验证外壳绑定后，复用完整候选匹配和原子发布。同内容重复提交保持原索引和实体。事实入口继续拒绝恢复等业务记录。

公开契约生成包含恢复提交与记录 Schema。[已验证状态交接](<persistence.md#已验证状态交接>)将完整实体和索引复制给新段写入器。新写入器只在本次恢复提交刷盘后开放普通追加。[恢复装配](<runtime-recovery.md>)通过 commitRecovery 从写入器私存的完整实体集合生成声明，绑定当前前驱，再复用原提交队列。调用方只提供本次身份与时刻。新段发布、维护记录与恢复后重读均由该装配入口协调。

## 模拟设备核对与结案

核对单由已发布的设备未解决影响、来源占用、锁定暂停或中断任务建立。标识采用首次建立条件的已提交事件 ID，设备、库存或任务相关版本变化时递增核对单版本。公共字段和权限见[人工核对](<../../../docs/spec/reconciliation.md>)。

| 核对单 | 结案条件与效果 |
|---|---|
| 等待任务中断 | 所有关联任务仅包含等待且已 `interrupted`，无在途单元、预算或库存预留、关联操作和待核对影响。提交空 `observations`，保留任务终态并释放任务占位。 |
| 独立库存占用 | 仅存在库存预留，无关联任务或设备影响。逐来源核对来源、批次、有效性和布局容量。原子发布核对单终态、当前库存声明和预留释放。 |
| 滴定加液段故障 | 关联一项锁定暂停任务和一段未知加液。先登记历史影响与针筒泵停机，采集系统空闲证据。结案提交当前 `system_state_event_id`、重建轴参考、空针筒和目标管液量三项声明。服务复核任务、操作和库存，原子提交现场状态、预留释放、原任务 `failed` 和核对单终态。 |

系统状态采集使用 `STATE SYSTEM`。发送意图、登记和原始观测进入权威日志，业务状态保持当前版本。无设备会话、停止证据失效或操作在途时拒绝采集。结案后当前设备会话继续受停止条件约束。

`reconciliation_committed` 保存用途、请求标识和核对项。重放使用初始化记录固定的来源与当时的实体版本，恢复登记或结案。服务等待刷盘后发布全部变化。原段确认量沿用原记录，历史执行通过 `operations[].resolved_by` 关联结案。

## 验证

关键验证覆盖以下路径。

- 等待和在途 UV 转为 interrupted，终态保持原值。
- 旧物理已知值降为候选，已有未知依据保留。
- 在途 UV 保留 500 步预算与 8750 nl 来源预留。
- 原输入隔离、缺失来源和版本耗尽。
- 从真实发布入口重建状态后生成恢复候选。

持久化与启动顺序遵守[持久化规格](<persistence.md#启动恢复>)。任务终态规则见[任务生命周期](<task-lifecycle.md#任务状态>)，物理依据见[人工核对](<../../../docs/spec/reconciliation.md#重启与损坏>)。
