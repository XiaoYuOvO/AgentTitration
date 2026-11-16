# 滴加批次收尾与份间截止点

[批次收尾候选](<../../src/application/tasks/dropwise-batch-finish.ts>)从安全抬针后的Dispense/done交接份内续批、下一份或后置清洗。候选只替换任务，预算、设备、精确余液和来源库存保持。

## 一次保存期限

[排液泵成功结算](<../../src/application/tasks/dropwise-dispense-pump-transition.ts>)在当前份送满且尚有下一份时，将deadline_at设为该次结算now_ms加固定dropwise_interval_ms。部分份与最终份保存null，第一份前和最后一份后均无额外等待。

计时采用业务确认时刻，不冒充Pico物理完成时刻。unit.next_progress在预留时仍保存null，成功事实结算才确定期限，与原清洗计时方式一致。

[目标已确认捕获](<../../src/application/actions/dropwise-target-context.ts>)核对非最终满份有有效期限，部分份和最终份无期限。抬针运动及零位移推进保留该值，交接时即使期限已过也不会重新起算。

## 交接前提

[受控上下文](<../../src/application/tasks/dropwise-batch-context.ts>)消费DropwiseDispenseLiftContext.createDone，复核已结算计量、预算、固定来源批次标定和完整依赖。设备须同步空闲且许可开启，XY位于固定目标管，Z已确认停止在0；针筒参考、能力、位置、停止和行程有效。

已知内容可为空或含后续份量及分数余液；同来源同批且容量内即可。当前时间及任务创建、开始、更新时间有序，捕获和候选均深复制冻结。

## 三条交接路径

- 部分份：保留份下标、份量和两层已送量，内容仍有完整标定脉冲时继续Target；否则转Source，批次下标加1。
- 非最终满份：进入Interval，份下标加1，使用原portionSteps生成固定下一份量，份内累计归零；累计量、批次和原deadline保持。
- 总量完成：进入PostClean，保持最终份计量并清除期限。无后置清洗时允许保留可信余液；需要清洗时要求内容精确为空，按固定废液位创建独立Post/Inspect子进度。

所有路径清除已完成传输，增加父node_index、任务存储version、task_version及progress_seq。唯一预算原值保留，来源库存不重新读取或扣减。

## 验证入口与范围

[纯交接测试](<../../tests/application/dropwise-batch-finish.test.ts>)从真实排液及抬针成功构造，覆盖第四份续批、固定下一份、迟到交接的期限保持、最终份余液和空内容清洗，以及必要身份、计量、预算、设备与时间拒绝和捕获隔离。

[泵候选](<../../tests/application/dropwise-dispense-pump.test.ts>)验证部分、非最终满份与最终份的期限规则；[实际泵发送及重放](<../../tests/application/dropwise-dispense-pump-executor.test.ts>)核对结算时刻期限，预留和结算的10种合法结构篡改在私存与合法哈希重放均拒绝。

当前7个文件、68项关键测试通过：收尾候选15项、滴加泵候选9项及执行8项、抬针候选10项及执行8项、目标准备12项、原添加收尾6项。类型检查、构建及141份契约生成通过，lint为0错误、150条警告，新增交接前提ready方法1条复杂度警告。省略后清洗次数的输入先经原fillPlanDefaults补为0，再进入要求字段齐全的固定计划。

[收尾提交](<dropwise-batch-commit.md>)按同一入口重算并发布交接。[下一份准备与门控](<dropwise-next-portion.md>)携带原期限跨补取和定位，在首次实际排液前强制检查，准备耗时抵扣原间隔。[完整滴加父驱动](<dropwise-driver.md>)串联上述交接，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
