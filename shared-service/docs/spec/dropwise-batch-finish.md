# 滴加批次收尾与份间截止点

## 范围与计时边界

[排液后抬针](<dropwise-dispense-lift.md>)的Dispense/done承接本次实际排液传输。本模块规定整份完成的截止点，并生成后续单任务交接候选；[收尾提交](<dropwise-batch-commit.md>)负责私存重算和发布，[下一份准备与门控](<dropwise-next-portion.md>)负责期限传递和排液门控，完整串联见[完整滴加驱动](<dropwise-driver.md>)。

依[动作行为](<action-behavior.md#滴加>)与[时间契约](<../../../docs/spec/numeric-contract.md#时间>)，逻辑份送达以最后一段排液完整成功且确认份内量为准。间隔起点采用该次业务成功结算的now_ms，沿用清洗结算计时惯例；这不是Pico物理完成时刻或终态observed_at。

DropwiseDispensePumpReservation.settle仅在当前份已送满且总量尚未完成时，将deadline_at设为本次结算now_ms加固定dropwise_interval_ms。部分份和最终份均保持null，第一份前和最后一份后无额外等待。期限必须是有效安全整数毫秒及日期。

原unit.next_progress保留未决期限null，成功结算才确定时间。DropwiseTargetContext的已确认捕获相应核对：非最终满份须有有效期限，部分份和最终份须为null；未确认的Target与Pump遵守[下一份准备期限规则](<dropwise-next-portion.md#准备阶段期限传递>)。抬针及其零位移推进保留该期限，排队、抬针和暂停均不得重算期限。

[下一份准备与门控](<dropwise-next-portion.md>)携带同一期限跨补取和定位，在下一份首次实际排液前检查；补取、排队及暂停耗时可抵扣。非最终满份收尾只负责生成Interval，[完整滴加驱动](<dropwise-driver.md>)负责调用下一份准备及目标排液等待。

## 交接上下文

DropwiseBatchContext接收task、device、now_ms，消费DropwiseDispenseLiftContext.createDone；映射结构错误为DropwiseIntakeError.InvalidState，实时前提不足使用PreconditionFailed，错误清洗节点使用InvalidIdentity。

任务与设备由原上下文深复制冻结，继续核对固定分份、两层用量、正选量及完整确认、唯一预算used等于累计量且所有reserved为0、来源批次标定和完整intake依赖。

设备须同步、空闲、许可开启且无未决影响，针筒能力、参考、版本、位置和停止依据有效；XY位于固定目标管，Z已确认停止在安全高度0。可信内容同来源同批且容量内，允许空、后续份量和分数余液。当前时间为安全整数及有效日期，创建、开始、更新和本次时间有序。

## 三条交接路径

prepareDropwiseBatchFinish(input, clean_node_id)只替换任务，清除已完成传输，父node_index加1，刷新当前完整依赖；份量、累计量、预算、设备和库存不重新计量。

- 当前份未满：份下标、份量和份内累计保持。内容至少有一个完整标定脉冲时进入Target并保持批次下标；否则进入Source并将批次下标加1，供新容量批次补取。deadline保持null，清洗节点须为空。
- 当前份已满且仍有下一份：进入Interval，份下标加1，用原portionSteps(total,count,index)生成下一份量，份内累计归零，累计已送量及批次下标保持，沿用泵结算保存的deadline。清洗节点须为空。
- 总量已完成：进入PostClean，保持最终份下标、份量及两层用量，清空deadline。post_clean_count省略或0时清洗子进度为空；大于0时内容须精确为空，再按固定post_clean废液位创建CleanStrategy.Post/Inspect子进度。非空余液返回PreconditionFailed，不丢弃可信余液。

需要清洗时，节点须为有效UUID，区别于父节点及原传输节点，废液位须能由固定定义解析。不需清洗时须传null。

候选保存设备身份及预期版本、本次时间，任务存储version、task_version、progress_seq各加1，updated_at使用本次时间。经原任务Schema后深复制冻结。

## 实现与验证

新增tasks/dropwise-batch-context.ts及dropwise-batch-finish.ts；在原泵成功结算和目标已确认捕获中接入deadline，不新增Schema、事件或依赖。

关键测试从真实排液及抬针成功构造，覆盖部分份继续复用、无完整脉冲补取、固定下一份、第四份中途与满份、最终份保留余液、空内容后置清洗与非空拒绝、期限在延迟交接中原值保留、错误身份/时间/计量/依赖/设备前提及捕获隔离。原泵测试增加部分/满份/最终份与期限断言，回归实际泵私存/重放、抬针候选和执行、目标准备及原添加批次收尾。

先单独提交方案再编码；运行npm run typecheck、npm run generate、npm run lint，Vitest按文件forks、单Worker和8GiB堆上限。关键验证最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)；M1-G2全验收后暂停人工审查。
