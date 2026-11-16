# 滴加父动作完成

[完成提交](<../../src/application/tasks/dropwise-completion.ts>)按[父完成规格](<../spec/dropwise-completion.md>)结束已送满全部固定份的Dropwise/PostClean。零次后置清洗允许保留已知空内容或同来源同批的可信余液；正次数须经过[全部清洗及末次抬针](<../spec/dropwise-post-clean-lift-after.md>)确认精确空内容和安全Z0。完成只发布任务和设备，不再取排液。

## 当前捕获与计量

[受控上下文](<../../src/application/tasks/dropwise-completion-context.ts>)捕获固定定义与冻结实体，要求Running、已开始未结束、无暂停取消及在途、当前父身份正确，传输、父期限及pending为空。零次要求清洗进度为空；正次数要求固定Post/Done、末次下标及废液位、空清洗期限和pending、不同清洗节点及完整清洗液/WATER来源。

末份下标、固定末份量、份内量及累计量必须全部闭合。固定总量来自完整标定量化，唯一预算匹配请求及标定，used等于全部已送量，所有reserved为0。计量辅助函数的NumericError在此边界转换为InvalidState，其他领域错误保留原代码。

设备须同步空闲且许可开启，针筒位置、参考、能力和停止依据有效。零次XY在固定目标管，来源捕获为空或唯一原药品来源，容量内可信余液同来源同批，完整intake依赖与当前设备同值。正次数XY在固定后置废液位、内容精确为空，另核对WATER就绪和完整parallel依赖。两路径Z均停止在0，任务时间从创建、开始、更新至本次时间有序。

## 两实体完成

父进度转Done并标记完成，保留分份、批次和已送量，按新设备刷新依赖。末动作使任务Succeeded；后续动作存在时保持Running并交接下标，完整ActionResult始终写入日志。任务version、task_version和progress_seq各加1。

设备version、device_state_version和液路version各加1，last_completed_action保存Dropwise身份及完成事件。精确内容、库存、物理资源、阀、last_source及invalidated_by保持。SameSource依据只更新液路版本，WaterCompleted依据清空，路径证据加入完成事件。

## 闭合提交与重放

[生命周期契约](<../../../contracts/src/dropwise-lifecycle-commit.ts>)的独立Complete变体限定两个替换及Dropwise完成结果。原单任务操作保持格式；全部变体分别编译并进入生成入口。

[CompleteMatcher](<../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.ts>)从当前私存重建完整草稿并逐值比较。[事件身份](<../../src/infrastructure/persistence/business-commit-state.ts>)绑定completion_event_id，[日志校验](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)拒绝不一致的event_id。原检查匹配器通过具体类型守卫保留完整提交关联，不裁剪替换列表。

同步后同时发布两实体，原回执幂等、排队旧候选拒绝，同步失败冻结普通提交。合法哈希重放仍须通过同一业务重算。正式恢复使未完成任务转Interrupted，旧及重构完成拒绝；已完成同内容只返回绑定本次storage_epoch的原回执。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-completion.test.ts>)覆盖空及分数余液、后续Wait、液路依据、完整计量和版本、当前前提拒绝及捕获隔离，含总9步但10份时的错误代码回归。

[持久化测试](<../../tests/persistence/dropwise-completion.test.ts>)使用[真实10份夹具](<../../tests/fixtures/dropwise-completion.ts>)，从Accepted和真实检查开始逐份执行现有连续排液、收尾和下一份准备，最终送完23步。零体积及1/2nl余液完成均核对零发送、物理资源/预算/库存保持和完整重放。

主要故障覆盖同步前旧值、排队候选、合法结构与哈希篡改、事件绑定、同步失败冻结及完成前后真实恢复。故障时分别核对已持久前缀的旧值和完整不确定尾行的候选值，不将writer尚未发布视为尾行不存在。

关键验证6个文件、59项通过：第二轮持久化完成9项、连续排液14项、收尾提交10项、下一份提交9项及原添加完成8项通过；第三轮定向纯候选9项通过。类型检查、构建及147份契约生成通过，lint为0错误、157条警告，新增上下文4条复杂度警告均在20上限内。省略清洗次数的测试先经原fillPlanDefaults进入固定计划，不扩大受控入口的结构准入。

[完整滴加父驱动](<dropwise-driver.md>)串联检查、补取、分份、等待、可选[正次数后置清洗](<dropwise-post-clean-driver.md>)和父完成。正式装配见[滴加运行会话](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
