# 独立清洗父动作收尾

## 范围与当前前提

[末次抬针](<standalone-clean-lift-after.md>)将独立父进度置为 Done/completed=false。[独立连续驱动](<standalone-clean-driver.md>)返回该状态，由调用方使用本入口零发送结束父清洗，保存完成结果及设备液路的上一个完成动作。正式服务受理另行装配。

StandaloneCleanCompletionContext 复用 StandaloneCleanContext 核对固定任务、独立父身份、次数、运行状态及空暂停取消在途。限定末次循环、Done、空期限，固定废液位与来源依赖须匹配。设备同步、空闲、许可和阀能力有效且无未决影响。液路及针筒内容已知，针筒精确为空，阀版本有效。XYZ 有参考与停止依据，XY 位于固定废液位，Z 为 0。两泵能力、参考、版本、位置和停止已知有效，位置位于固定行程内。完整依赖等于 parallelPumpDependencyVersions，保留清洗液与 WATER 捕获库存依据。时间须为有效安全整数。

## 完成候选与结果

completeStandaloneCleanTaskCommit 接受任务、设备、时间以及 commit_id、operation_id、completion_event_id 和关联。各身份须为 UUID，关联绑定当前任务与动作，去除单元、通信编号及成员下标。

设备存储版本、device_state_version 与液路版本各加 1。last_completed_action 保存 Clean、当前动作和完成事件，液路证据合并完成事件。保留 last_source、已知空针筒、阀输出、物理资源和原 invalidated_by；skip_basis 清空。该完成建立清洗结果证据，后续添加跳过仍遵守[液路策略](<liquid-path-state.md>)，不产生 WaterCompleted 依据。

进度保持 Done，completed 改为 true，node_index 加 1，完整依赖从新设备重算。ActionResult 保存完成时间、完整完成进度和完成事件。任务存储版本、task_version 与 progress_seq 各加 1。当前为末动作时任务 Succeeded，保留完成进度及 finished_at；尚有下一动作时保持 Running、action_index 加 1、progress 和 finished_at 为空。预算、库存、循环次数及下标保持原值。

## 闭合提交与私存重算

SimulationEffectOperation 增加 CleanComplete，值为 clean_complete。SimulationCleanCompletionDraft/Record 使用 EffectCommitted、phase=null、完整 Clean ActionResult，空事实与结算键，changes 固定任务和设备两项。载荷绑定设备身份、预期版本、时间及 completion_event_id。加入完整操作校验表、业务草稿记录联合和 Schema 生成入口。

业务状态强制日志 event_id 等于 completion_event_id，Codec 验证该绑定。专用私存匹配器从当前任务设备重算全部候选，检查设备预期版本和全部任务空在途，再逐项比较完整草稿。重放采用相同闭合 Schema 和匹配器、使用原时间，合法哈希无法替代业务检查。完成事件可被任务结果和液路证据引用。

同步成功后同时发布任务设备，失败保留已发布状态。同内容重试返回原回执，排队旧候选拒绝。恢复中断任务并使所需物理依据失效，旧收尾候选拒绝。

## 验证

实际 AT1 与独立 Pico 串联两次取液、等待、排液阀、双泵和末次抬针，再提交完成。验证共享/独立来源、末动作成功及后续 Wait 交接，完成记录零发送、空针筒与物理资源保留、精确库存原值和完整重放。后续动作分支在初始化前固定计划。

主要负例覆盖未完成循环、旧阶段、非空针筒、错误安全高度、泵停止未知或 WATER 依赖失配。私存与合法哈希重放拒绝结果、液路完成动作、下一任务推进和来源篡改；完成事件身份不匹配拒绝。验证同步前不可见、同步失败、重复提交、旧候选及正式恢复后拒绝。

运行类型检查、构建、Schema 生成与 lint，回归独立循环、末次抬针及添加收尾、既有日志 Codec。关键验证按文件执行，本功能从第 1 轮计数，最多 3 轮。遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)，方案先单独提交再编码。
