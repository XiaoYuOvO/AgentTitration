# 添加父动作收尾

## 范围

[批次收尾](<add-batch-finish.md>)已送满后，独立完成提交结束父添加。入口承接零次后置清洗的空子进度，以及[末次抬针](<post-clean-lift-after.md>)后的清洗 Done。入口承接已送满的末批，累计预算及批次约束见[多批次规则](<add-multiple-batches.md>)。

## 受控上下文

AddCompletionContext 接收当前任务、设备和时间。固定任务通过 ValidatedTaskDefinition 验证，也可复用调用方已验证的固定定义。设备通过实体 Schema 验证并核对身份。任务须运行中，暂停、取消和两级在途为空。当前父添加须为 PostClean 且未完成，动作身份和下标一致。batch_index 保留末批下标且小于正的总脉冲，batch_steps 为 0，传输进度为空。

固定请求量按 SYRINGE 标定量化，正总量须等于 total_steps 和 delivered_steps。唯一动作预算须匹配请求量、标定身份和版本，used_steps 等于已送量，reserved_steps 为 0。收尾保留预算及全部计量字段。

post_clean_count 为 0 时，clean_progress 须为空。完整依赖使用 intakeDependencyVersions，唯一来源须匹配固定网格药品身份、批次和版本。XY 须在固定目标管坐标，Z 须在安全高度 0。

post_clean_count 大于 0 时，清洗须为 Post/Done，cycle_count 等于固定次数，cycle_index+1 等于 cycle_count。废液位匹配固定后置配置，期限和子在途为空，清洗节点区别于父节点。完整依赖使用 parallelPumpDependencyVersions，并通过原 cleanLiftSourcesMatch 核对清洗液及 WATER 来源。XY 须在后置废液位，Z 须在安全高度 0。

设备须同步、空闲、运动许可有效且无未决影响。液路和空针筒须已知，阀版本须有效。液路 invalidated_by 表示跳过依据失效，收尾保留原记录。清洗取液写入的 SourceChanged 记录沿用原事实。XYZ 须有有效参考和停止依据。针筒须有有效能力、参考、版本、位置及停止依据，位置在固定行程内。正次数分支同时核对 WATER 的相同前提。来源库存捕获依据保留原值，收尾保持库存原值。

时间须为有效安全整数。结构和阶段错误使用 AddIntakeError.InvalidState，设备、内容及依赖不足使用 PreconditionFailed，身份错误使用 InvalidIdentity。

## 两实体完成提交

AddLifecycleOperation 增加 Complete，业务值为 complete。闭合 AddCompletionCommit 和 Record 沿用 AddLifecycleCommitted 事件。payload 保存设备身份与预期版本、父节点、completion_event_id、本次时间及完整添加 ActionResult。changes 恰好按任务、设备顺序替换两个实体，输入事实和结算键为空。

completeAddTaskCommit 从受控上下文重算全部替换值。父阶段变为 Done，completed 为 true，node_index 增加 1。清洗 Done 子进度、已送量、来源依据和预算保持原值。ActionResult 使用本次完成时间和完成事件依据。

设备存储版本、device_state_version 和液路版本各增加 1。last_completed_action 保存添加身份及完成事件。last_source、针筒内容、阀及物理资源保持原事实。SameSource 跳过依据保留原来源和证据，并更新液路版本；WaterCompleted 依据清为空。液路 evidence_ids 合并完成事件。父依赖使用新液路版本重算，并保留完整来源依据。

任务存储版本、task_version 和 progress_seq 各增加 1。末动作结束时，任务变为 Succeeded，保留完成进度并设置 finished_at。计划尚有下一动作时，任务保持 Running，action_index 增加 1，progress 和 finished_at 为空。本次 ActionResult 仍完整写入完成记录。

私存从当前任务和设备重算完成候选，使用完整静态处理器表选择 Complete。同步后同时发布任务和设备，发送次数为 0。同内容重试使用原回执，排队旧候选拒绝。日志 event_id 须等于 completion_event_id。重放使用相同 Schema、工厂和原时间，合法哈希篡改仍须拒绝。

## 验证

候选覆盖零次、单次及多次清洗后的末动作收尾，以及计划尚有下一动作的分支。核对安全高度、空针筒、唯一预算、完整来源和 WATER 依赖。未完成循环、错误位置、非空针筒和过期依赖阻止完成。

独立模拟 Worker 在初始化前固定计划及后置次数。零次路径执行目标排液及抬针；正次数路径执行后置液路和末次抬针。完成提交须零发送，并保持库存、预算、物理资源和已送量。验证任务与设备同步前不可见、同步失败保留原状态、重复及排队候选，以及完整重放和正式恢复。

私存及合法哈希重放须拒绝以下篡改：

- 预算或来源依赖。
- 动作结果或液路完成动作。
- 任务推进或完成事件绑定。

运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。最多 3 轮关键验证，方案与代码分别提交。
