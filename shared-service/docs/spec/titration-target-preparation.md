# 滴定首次目标准备与持久化

## 范围与机械传输

按[视觉协作](<../../../docs/spec/vision-collaboration.md#上下文与就绪>)，目标定位和液路准备之后才发布机械就绪，预算只在受理具体视觉加液段时预留。本入口承接首次检查的Target/无传输，或[取液后抬针](<titration-intake-lift.md>)的Aspirate/Done，构造Target/Lift机械传输并以单任务生命周期提交持久化。[目标定位及新鲜查询](<titration-target-position.md>)承接至Target/Valve，切排液阀及视觉窗口由后续入口承接，正式服务仍为8类。

与添加和滴加的固定排液批次不同，本目标传输的selected_steps和confirmed_steps均为0，表示尚无视觉加液段，不能据此派发泵。保持所有目标预算及父used_steps/reserved_steps=0、固定vision_session_id、项目资源、空窗口/段/补取/结论；不将针筒余量或剩余预算预先变成加液单元。现有TransferProgressSchema允许0，无需扩大通用字段。

## 受控上下文

新增tasks/titration-target-context.ts提供TitrationTargetContext，输入当前task/device/now_ms和可选固定定义。复用initialTitrationProgress及TitrationInspectionContext核对固定预算、项目资源和初值。当前任务Running，开始时间已保存，无暂停/取消/完成/在途，动作身份及下标匹配，父和传输无在途。

完整TitrationStage静态入口表仅支持两种情况：

- Target入口须node_index=1、transfer_progress=null且来源依赖为空，保留首次检查的固定会话与当前完整设备依赖。
- Aspirate入口经TitrationIntakeLiftContext.createDone核对完整确认、实际内容与来源、结算后依赖及Z=0已停止。TransferPositionError映射TitrationIntakeError.InvalidState，实时不足使用PreconditionFailed。

设备同步、Idle、armed可信true且无未决影响。针筒能力和motion配置、参考、位置、停止及资源版本有效，当前位置在配置范围内。液路与内容已知、阀版本有效。内容属于固定网格来源同批、不超过针筒容量且至少包含一个完整标定脉冲；实际排液选量、行程和预算额度留给视觉段门禁。完整intake依赖须匹配当前设备，允许空来源依赖或保留取液后的唯一来源/库存版本，来源配置身份和版本须一致。本次不重新查询或选取库存。

解析固定target_tube得到目标坐标，目标解析失败为PreconditionFailed。时间为安全整数、可序列化且不早于当前任务更新时间，保留创建/开始/更新时间顺序。

## 纯候选及提交

新增tasks/titration-target-preparation.ts提供prepareTitrationTarget(input, node_id)，要求新传输UUID区别于父节点和旧传输节点。父转Target、node_index加1，传输为Dispense/Target/Lift，绑定固定目标管、来源、批次、针筒标定及新子节点，两级无在途，selected_steps=confirmed_steps=0。仅增加task实体、task_version及progress_seq并更新timestamp。预算、设备、库存、内容和液路均保持。

新增tasks/titration-target-commit.ts提供prepareTitrationTargetCommit(input, identity)，复用TitrationIntakeCommitIdentity中的commit_id、operation_id、parent_node_id、transfer_node_id及correlation，校验当前父节点并绑定任务/动作/操作，去掉原生单元和通信编号字段。

TitrationLifecycleOperation增加PrepareTarget=prepare_target。TitrationTargetCommit/RecordSchema沿用titration_lifecycle_committed，payload保存device_id/expected_device_version、parent_node_id、transfer_node_id、now_ms、具体operation和null action_result；changes仅一个已有任务，input_event_ids和settlement_keys为空，无库存字段。生命周期草稿/记录联合、业务与日志Codec静态校验表及生成脚本同步扩展。

## 私存、发布与恢复

business-titration-lifecycle-matching增加PrepareTarget具体匹配器，从当前私存任务和设备核对设备预期版本，重建完整提交并逐值比较，任务沿原CAS。读副本同版本伪造内容、预算、会话、目标、依赖或选量也不能改变私存重算结果。准备不产生设备发送，设备/库存/液路不变。

同步成功后才一次发布Target/Lift及新的进度；同步前为旧任务和零预算占用，失败保持已发布值并冻结。重复提交返回原回执，排队旧候选拒绝。完整重放复用同一匹配器，合法哈希不替代业务重算。已发布PrepareTarget同时作为后续目标定位查询初始锚点，与PrepareIntake并列。正式恢复中断任务并保留已发布机械进度和零预算占用，未发布旧准备及恢复后新建候选都拒绝。

## 验证与提交顺序

新增tests/fixtures/titration-target.ts、tests/application/titration-target-preparation.test.ts和tests/persistence/titration-target-commit.test.ts。关键验证覆盖：

- 首次检查可信余液直接准备、真实Worker完整取液/抬针后准备，Target/Lift零选量、零预算预留及固定会话资源，库存/设备原值与零新增发送，完整重放、幂等回执和初始位置锚点。
- 空/分数内容、错来源/批次、未知物理量、旧依赖、不完整取液/未到安全高度、无效身份/时间拒绝。
- 同步前旧值可见、同步失败冻结、排队旧候选、同版本副本伪造，以及合法Schema/哈希的选量/预算/会话/目标/来源依赖篡改在私存及重放拒绝；恢复后旧候选拒绝。

主Agent统一运行npm run typecheck、npm run generate（含构建）、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限运行新两份测试、titration-intake-lift-executor.test.ts和titration-intake-commit.test.ts。先独立提交完整方案再编码，最多3轮关键验证。保留用户文件和旧数据，M1-G2全验收后暂停人工审查。用户待决事项：无。
