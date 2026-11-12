# 添加父动作收尾

[完成入口](<../../src/application/tasks/add-completion.ts>)按[收尾规格](<../spec/add-completion.md>)承接零次后置清洗的空进度和末次清洗 Done。入口一次提交任务、设备和添加动作结果。末动作结束后任务成功；计划尚有下一动作时，任务保持运行并交接动作下标。

## 当前状态与计量

[完成上下文](<../../src/application/tasks/add-completion-context.ts>)固定本次任务和设备副本。父添加须处于 PostClean 且未完成，保留末批下标，传输及两级在途为空。唯一动作预算核对固定请求量及 SYRINGE 标定，已用量须等于完整已送量，预留须为 0。

零次后置清洗要求空清洗子进度，药品来源与固定网格匹配。XY 须在目标管，Z 须在安全高度 0。正次数要求 Post/Done 和最后一次循环，XY 须在固定后置废液位，Z 须在安全高度 0。完整来源核对复用 cleanLiftSourcesMatch。

设备须同步、空闲、运动许可有效且无未决影响。液路和空针筒须已知，阀版本须有效。清洗产生的 SourceChanged 记录保留原值，继续撤销来源跳过依据。XYZ 参考及停止须有效。针筒须有能力、参考、版本和停止依据；正次数同时检查 WATER。完整依赖分别复用 intakeDependencyVersions 或 parallelPumpDependencyVersions。

## 完成候选与提交

[生命周期契约](<../../../../contracts/src/add-lifecycle-commit.ts>)提供闭合 Complete 草稿和记录。action_result 限定已完成的添加进度，changes 固定任务、设备顺序。payload 保存父节点、设备版本、原时间和完成事件身份。

完成候选保留计量、预算及清洗 Done 子进度。父阶段变为 Done，completed 为 true。任务存储版本、task_version、progress_seq 和父 node_index 各增加 1。末动作保存完成进度及 finished_at；否则清空当前进度并增加 action_index。动作结果始终保存在完成记录中。

设备存储版本、device_state_version 和液路版本各增加 1。last_completed_action 记录添加身份和完成事件，液路证据合并完成事件。SameSource 依据保留原来源及证据，并更新版本。WaterCompleted 依据清空。针筒内容、last_source、阀及资源物理事实保持原值。父完整依赖使用新液路版本，来源库存捕获依据保持原值。

[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)通过静态完整表选择完成类，从当前实体重算全部草稿。[提交快照](<../../src/infrastructure/persistence/business-commit-state.ts>)绑定实际日志 event_id。[日志 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)核对完成事件身份。重放复用相同业务工厂，原 4 类生命周期记录保持原格式。

同步成功后，写入器同时发布任务及设备。同步前或同步失败时，原实体保持可见。完成提交发送次数为 0。同内容重试返回原回执，排队旧候选拒绝。正式恢复中断未完成任务，保留已用预算并拒绝旧完成。

## 验证入口

[候选测试](<../../tests/application/add-completion.test.ts>)覆盖零次及完成清洗两条路径、下一动作交接和跳过依据。预算、已送量、安全位置、两泵停止及版本、来源失配均有门禁验证。

[持久化测试](<../../tests/persistence/add-completion.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/add-completion.ts>)执行目标排液及抬针，或完整后置液路及末次抬针。计划和次数在初始化前固定。用例核对 0、1、2 次后清洗的任务成功，以及后续等待的动作下标交接。

持久化用例同时核对零发送、库存及预算原值、完整重放、同内容重试和排队旧候选。预算、来源、动作结果、液路完成动作、任务推进及完成事件篡改分别经私存和合法哈希重放拒绝。同步失败和正式恢复另有验证。

第 3 轮关键验证通过 9 个文件、73 项测试，其中新增收尾测试 14 项。类型检查、构建及 119 份 Schema 生成通过。lint 为 0 条错误、116 条复杂度警告。
