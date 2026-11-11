# 添加首次排液批次收尾

[批次收尾入口](<../../src/application/tasks/add-batch-finish.ts>)按[收尾规格](<../spec/add-batch-finish.md>)承接 Dispense/done。已送量不足总量时进入下一批次的 Source，已送满时进入 PostClean。父动作保持未完成。

## 当前批次与设备

[收尾上下文](<../../src/application/tasks/add-batch-context.ts>)通过 AddDispenseLiftContext.createDone 复核首次批次。固定来源、子确认量和唯一预算沿用原目标上下文。used_steps 等于已送量，reserved_steps 为 0。

当前设备须同步、空闲且运动许可有效。针筒须已参考、停止且有运动能力。液路和精确空内容须已知，来源和批次须匹配。完整依赖保留原药品库存依据。XYZ 须已参考并停止，XY 位于固定目标管，Z 位于安全高度 0。

## 阶段与后置次数

候选根据固定总量和已送量决定阶段。Source 分支增加 batch_index，清空批次选量及两个子进度。PostClean 分支保留 batch_index，并清空批次选量和传输进度。

后置次数取固定动作的 post_clean_count。次数为 0 时，清洗进度和 clean_node_id 均为空。次数大于 0 时，新清洗节点须区别于父节点和原传输节点。废液位取固定 actions.post_clean.waste_id，并通过原位置解析器复核。

清洗进度从 Post/Inspect 开始，cycle_index 为 0，cycle_count 等于动作次数。候选增加父 node_index、任务存储版本、task_version 和 progress_seq。已送量、预算和来源依赖保持原值。

## 闭合提交与重放

[生命周期契约](<../../../../contracts/src/add-lifecycle-commit.ts>)新增 FinishBatch 草稿和记录。联合、Codec、私存校验器及生成入口装配该变体。原准备变体保留原字段和格式。

[草稿入口](<../../src/application/tasks/add-lifecycle-draft.ts>)绑定当前父节点和本批传输节点。payload 保存设备版本、本次时间及可空清洗节点。changes 只替换任务，action_result 为空。关联固定任务、动作和操作身份，并清理原生单元字段。

[私存匹配器](<../../src/infrastructure/persistence/business-add-lifecycle-matching.ts>)通过静态完整表选中专用类。匹配器从私存重建任务及设备，重新计算整个草稿。重放复用同一匹配器。合法哈希只证明字节链完整，阶段、次数、预算和来源依据仍须与当前重算同值。

同步前原 Dispense/done 可见，同步后只发布收尾任务。设备、空针筒和库存保持原值。同内容重试返回原回执，排队旧候选拒绝。同步失败保留原实体。正式恢复保留已用预算并中断任务，旧收尾候选拒绝。

## 验证入口

[候选测试](<../../tests/application/add-batch-finish.test.ts>)覆盖已送满后的零次和正次数清洗，以及已送量不足总量时的 Source 分支。测试使用区别于前置和独立清洗的后置废液位。无法解析该废液位时，候选拒绝。动作次数和预算须保持规定值。错误阶段、已送量或预算失配阻止准备。设备门禁覆盖错误 XY/Z 位置、XYZ 参考失效或停止未确认、运动许可关闭。空内容和依赖失效另作门禁验证。

[持久化测试](<../../tests/persistence/add-batch-finish.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/add-batch-finish.ts>)串联取液、目标排液及安全抬针。收尾提交零发送，完整重放核对任务、设备和库存。

持久化用例覆盖同步前不可见、排队旧候选和同内容重试。阶段、次数、预算及来源依赖篡改分别经私存和合法哈希重放拒绝。设备版本及节点失配同样拒绝。恢复后保留已用预算，旧候选及更换提交身份的旧内容均拒绝。

最终关键验证通过 5 个文件、36 项测试，其中新增 13 项。类型检查、构建及 117 份 Schema 生成通过。lint 为 0 条错误、107 条复杂度警告。

[后置首次定位](<post-clean-position.md>)已承接非空清洗进度，[循环交接](<post-clean-cycle.md>)已接入后续液路。[父动作收尾](<add-completion.md>)承接零次清洗或末次抬针后的 Done。后续批次执行另行接入。
