# 添加首次排液批次收尾

## 范围

[排液后安全抬针](<add-dispense-lift.md>)完成后，添加处于 Dispense/done。本功能收尾当前已送批次，只替换任务。剩余用量返回 Source，按[多批次规则](<add-multiple-batches.md>)继续取排液；已送满进入 PostClean。[后置首次定位](<post-clean-position.md>)承接非空清洗进度。[后置液路循环](<post-clean-cycle.md>)及[父动作收尾](<add-completion.md>)承接已送满分支。

## 当前前提

AddBatchContext 使用 AddDispenseLiftContext.createDone，复用固定任务、当前批次、药品来源及唯一预算核对。子确认量等于本批选量，累计已送量包含此前各批和本批确认量。预算 used_steps 等于已送量，reserved_steps 为 0。任务须运行中，暂停、取消、清洗子进度和两级在途为空。

液路及空针筒须已知，内容来源和批次须匹配本批。完整依赖须匹配当前设备，并保留原药品库存依据。设备须同步、空闲、运动许可有效且无未决影响。XYZ 须已参考并确认停止，XY 位于固定目标管坐标，Z 位于安全高度 0。针筒参考、版本、能力及停止依据须有效。

本次时间须为有效安全整数。结构及阶段错误使用 AddIntakeError.InvalidState，设备或内容不足使用 PreconditionFailed，节点不符使用 InvalidIdentity。

## 任务候选

prepareAddBatchFinish 接收任务、设备、时间和可空 clean_node_id。下一阶段由固定总量和动作的 post_clean_count 决定。

仍有用量时，父阶段进入 Source，batch_index 增加 1。batch_steps 清为 0，传输及清洗子进度为空，clean_node_id 须为空。下一取液入口重新捕获当前库存并选量。

已送满时，父阶段进入 PostClean，batch_index 保持原值。batch_steps 清为 0，传输子进度为空。post_clean_count 缺省为 0，次数为 0 时 clean_progress 及 clean_node_id 均为空。

次数大于 0 时，clean_node_id 须为区别于父节点和本批传输节点的新 UUID。候选建立 Post/Inspect 清洗子进度，cycle_index 为 0，cycle_count 等于动作次数。废液位使用固定 actions.post_clean.waste_id，并通过原位置解析器复核。后置次数沿用动作值。

候选增加父 node_index。任务存储版本、task_version 和 progress_seq 各增加 1，updated_at 使用本次时间。已送量、预算和完整来源依赖保持原值。父动作保持未完成，设备、针筒及库存保持原值。

## 闭合提交与重放

AddLifecycleOperation 增加 FinishBatch，业务值为 finish_batch。AddBatchFinishCommitSchema 和记录 Schema 使用原 add_lifecycle_committed 事件。payload 保存设备身份与预期版本、父节点、本批已完成传输节点、可空 clean_node_id 及本次时间。action_result 固定为空。

changes 恰好替换一个已有任务，input_event_ids 和 settlement_keys 为空。关联固定任务、动作和操作 UUID，清理原生单元关联字段。已有准备变体保持原格式，生命周期联合和完整静态校验表增加收尾变体。生成入口输出新草稿和记录 Schema。

写入器从当前私存任务及设备重建完整候选。设备版本及父子节点须匹配。预算、阶段、次数、来源依赖和全部替换值须与重算相同。同步前保持原 Dispense/done，同步后只发布收尾任务。

同内容重试使用原回执。排队旧候选在前序发布后拒绝。重放使用相同匹配器，合法哈希篡改仍须拒绝。同步失败保留原状态并关闭普通提交。正式恢复中断任务并保留已用预算，旧收尾候选不能推进。

## 验证

候选覆盖全量零后清洗、全量有后清洗和已送量不足总量分支。核对动作次数、固定废液位、预算原值及父子增量。错误节点、非 Done、已送量或预算失配、非空针筒、错误位置和旧依赖阻止准备。

独立模拟 Worker 完成原取液、目标排液和抬针后提交收尾。核对零发送、设备及库存原值、PostClean 和完整重放。验证同步前不可见、排队旧候选、同内容重试、同步失败及恢复前后拒绝旧候选。

伪造阶段、清洗次数、预算或来源依赖须在私存和合法哈希重放中拒绝。回归原目标准备、取液准备和排液后抬针。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
