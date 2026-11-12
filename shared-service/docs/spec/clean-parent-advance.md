# 前置清洗完成后推进父添加

## 范围

全部前置清洗完成的[末次抬针](<clean-lift-after.md>)发布 clean_progress.done 后，通过原 CleanPositionExecutor.advance 将父添加从 PreClean 推进到 Source。本功能打通清洗结束至[来源准备](<add-intake-preparation.md>)的交接，[多循环交接](<pre-clean-cycle.md>)负责中间液路。

推进只更新任务。设备、液路、库存、预算和添加确认量保持原值，不发送设备命令，也不分配设备单元。

## 当前前提

CleanPositionContext 的静态阶段表增加 DoneHandler。原 PreCleanContext 继续复核任务运行状态、固定添加身份和清洗子节点。父、子在途标记及 inflight_unit 均须为空。

处理器只接受最后一次循环：cycle_index+1 等于固定 cycle_count、deadline_at 为空。固定来源身份、批次、版本及库存身份继续遵守末次抬针的捕获规则。

每次决策复核已知空针筒、两泵已知位置与停止依据。Z 位置须已知为 0，停止须已知为 true。设备未决影响、未知内容或未知位置及停止依据返回锁定的 device_unknown；已知非空、未停止或非安全高度返回 precondition_failed。

父依赖须匹配当前设备、平台、针筒、阀及液路，并保留 WATER 资源版本和原来源捕获依据。依赖变化时暂停，推进不增加恢复运动。

## 下一进度与持久化

成功候选采用 advance，父 stage 变为 Source，clean_progress 变为 null，transfer_progress 继续为空。父 node_index 增加 1。父节点、动作下标及实验业务量保持原值。完整依赖沿用本次复核结果，清洗完成记录继续由原日志保存。

prepareCleanPositionAdvance 复用 position_advance 草稿，changes 只包含任务。存储 version、task_version 和 progress_seq 各增加 1，updated_at 使用 now_ms。payload 保存 expected_device_version，原事实输入和结算键为空。

请求继续绑定推进前的清洗子节点。私存从原当前任务及设备，通过同一静态工厂重算候选。预算、来源依赖或目标阶段被篡改时整条拒绝。已进入 Source 的任务拒绝重复清洗请求；相同提交的写入器重试返回原回执。

同步成功前保持旧任务可见，成功后发布 Source。同步失败保留原 done 任务并阻塞执行器。重放采用相同匹配规则；正式恢复后的中断任务拒绝旧候选。

## 验证

纯候选承接双泵及末次抬针完整成功，核对 Source、清洗子进度清空、完整依赖和原业务量。关键拒绝覆盖未完成抬针、非安全高度、未知停止和旧依赖。

独立模拟 Pico Worker 完成清洗链后，通过原 advance 提交交接。核对没有新增设备发送、完整重放、相同提交重试及旧请求拒绝。私存篡改拒绝、同步门控、同步失败和恢复后旧候选拒绝须覆盖。

回归末次抬针、原定位纯进度及定位执行器。运行 npm run typecheck、npm run generate 和 npm run lint。关键测试按文件使用单 Worker 和 8 GiB 堆上限，同一功能最多 3 轮验证。方案和代码分别提交。
