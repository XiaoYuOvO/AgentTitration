# 滴加父动作完成提交

## 范围

[批次收尾](<dropwise-batch-commit.md>)送满固定总量并发布PostClean后，completeDropwiseTaskCommit结束父滴加。0次后置清洗允许已知空内容或同来源同批的可信余液；正次数由[后置清洗连续驱动](<dropwise-post-clean-driver.md>)完成固定全部清洗及[末次抬针](<dropwise-post-clean-lift-after.md>)，在废液位安全Z0确认精确空内容，符合[滴加行为](<action-behavior.md#滴加>)。[完整滴加驱动](<dropwise-driver.md>)调用本完成入口，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

## 受控上下文

DropwiseCompletionContext接收task、device、now_ms，可复用固定ValidatedTaskDefinition。捕获与候选均深复制冻结。任务须Running且已开始未结束，无暂停、取消、在途；当前动作为未完成Dropwise/PostClean，动作身份、下标和父节点正确，父pending、传输及期限为空。0次要求清洗进度为空；正次数要求Post/Done、固定次数和末次下标、固定废液位、不同清洗节点、空清洗期限及pending，完整清洗液/WATER来源捕获有效。

固定总脉冲按完整SYRINGE标定量化，份数及末份须有效。portion_index等于固定份数减1，portion_steps等于原portionSteps的末份量，portion_delivered_steps等于该份量，delivered_steps等于total_steps及固定量化总量。batch_index保留且小于正总脉冲。唯一动作预算的请求、标定身份版本及used须匹配，全部预算reserved为0。

设备结构与身份有效，同步、空闲、许可开启且无未决影响。0次XY停止在固定目标管，正次数XY停止在固定后置废液位，Z均停止在安全高度0；XYZ参考及停止依据沿原valveAt检查。针筒能力、参考、资源版本、已知位置和停止依据有效，位置在固定行程内；正次数另复核WATER相同前提。液路已知、阀版本有效，0次精确内容在容量内，正次数精确为空。

0次固定active网格来源按source坐标唯一匹配，原来源依赖允许空或唯一匹配来源/批次/版本/库存身份，完整intake依赖与当前设备同值；空依赖保留直接余液复用依据，非空余液须同来源同批。正次数按清洗液/WATER绑定合并1或2份来源，完整parallel依赖与当前设备同值。完成均不读取或更改库存。

now_ms为有效安全整数，任务时间满足创建≤开始≤更新≤本次时间。结构/阶段/计量错误使用原DropwiseIntakeError.InvalidState，设备、内容、来源或依赖不足使用PreconditionFailed，身份错误使用InvalidIdentity。

## 两实体完成与液路记录

DropwiseLifecycleOperation新增Complete，值complete。闭合DropwiseCompletionCommitSchema及RecordSchema沿用DropwiseLifecycleCommitted，payload保存设备身份与预期版本、父节点、completion_event_id、now_ms及完整Dropwise完成ActionResult。changes恰好按任务、设备顺序替换，事实输入及结算键为空，移除原生关联字段。完成变体沿完整生命周期静态草稿/日志校验及生成入口装配。

父进度转Done、completed为true、node_index加1，分份、批次、两层计量、预算和来源捕获保持。ActionResult的completed_at为本次时间，证据为completion_event_id。末动作使任务Succeeded并设置finished_at；尚有下一动作则保持Running、动作下标加1，progress和finished_at为空，日志保留完整动作结果。任务version、task_version及progress_seq各加1。

设备version、device_state_version及液路version各加1。last_completed_action保存Dropwise身份和完成事件，路径证据合并该事件。可信余液、last_source、invalidated_by、阀和全部物理资源保留。SameSource跳过依据保留原来源/批次、动作和证据，只更新液路版本；WaterCompleted依据清空。父依赖按新设备重新计算并保留来源捕获。

## 私存、事件身份与恢复

CompleteMatcher读取当前私存任务和设备版本，调用同一完成入口重建完整草稿并逐值比较，任务CAS同时生效。同步后同时发布两实体，发送次数为0。同内容重试返回原回执，排队旧候选拒绝，同步失败冻结普通提交并保留此前已发布值。

snapshotBusinessCommit将Complete的completion_event_id绑定为日志event_id；日志校验拒绝两者不一致。完整重放使用同一Schema、原时间和业务重算，合法哈希篡改仍拒绝。不新增定位锚点。正式恢复中断未完成任务并拒绝旧及重构候选；已完成同内容只返回绑定新storage_epoch的原回执。

## 验证与文件

新增application/tasks/dropwise-completion-context.ts及dropwise-completion.ts；扩展生命周期契约、静态变体校验、业务匹配、事件身份绑定、日志codec与scripts/generate.mjs。具体类及完整静态表沿原添加完成写法，不改原添加或加水行为。

纯候选验证空内容/可信分数余液、下一动作交接、完整计量及预算、版本和液路完成记录、SameSource/WaterCompleted依据、当前身份/依赖/时间/位置拒绝与捕获隔离。正次数须完成全部清洗及末次抬针，关键验证见[末次抬针规格](<dropwise-post-clean-lift-after.md>)。

独立模拟Pico从真实检查和目标准备开始，通过现有来源/目标连续驱动、批次收尾及下一份准备实际排完全部10份后发布最终PostClean，完成提交零发送，核对预算、余液、库存、物理资源、ActionResult和全日志重放。覆盖最后动作及后续等待动作，精确空及1/2nl余液。

主要故障覆盖两实体同步前旧值、排队旧候选和幂等，合法Schema的预算/末份/来源/液路记录/任务推进/ActionResult篡改在私存与合法哈希重放拒绝，事件身份失配、同步失败冻结及完成前后真实commitRecovery。保留原滴加连续排液、下一份收尾及添加完成关键回归。

方案先单独提交再编码。运行npm run typecheck、npm run generate及npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。长流程每500ms PING，精确零日志前暂停并等待心跳，关闭时清理计时器。最多3轮关键验证，保留用户文件和旧数据，M1-G2全部验收后暂停人工审查。
