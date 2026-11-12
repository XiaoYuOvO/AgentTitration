# 添加首次目标批次准备与提交

## 范围

[取液后安全抬针](<add-intake-lift.md>)完成后，添加处于 Aspirate/done。本功能生成 Target/lift，按已吸入量预留本批目标预算。[目标管定位](<add-target-position.md>)承接 Target/lift，实际排液随后接入。

本入口承接当前批次，累计预算遵守[多批次规则](<add-multiple-batches.md>)。目标传输节点使用新 UUID，区别于父节点和原取液节点。选量沿用已确认取液量，batch_index、batch_steps 和 delivered_steps 保持原值。

## 当前上下文

AddIntakeLiftContext 增加专用 createDone 入口。原 create 继续限定 LiftAfter，内部捕获只接受两个入口指定的阶段。共用来源上下文核对当前批次、完整确认量及累计预算。内容校验沿用抬针的精确药品体积、来源、批次及完整依赖规则。

AddTargetContext 使用 createDone，捕获固定定义、任务和设备。任务须运行中，暂停、取消、两级在途及清洗子进度为空。父阶段为 Aspirate，传输方向为 Aspirate，子阶段为 Done。确认量等于原正整数选量，且不超过总量。

当前设备须同步、空闲、运动许可有效且无未决影响。针筒内容、位置和停止依据须已知，针筒须已停止，参考、能力及版本有效。已确认 Z 参考、位置和停止须证明安全高度 0。当前设备完整依赖须匹配父捕获值。

固定目标管通过原位置解析器解析，复用布局配置深度。原针筒内容须等于本批名义体积。资源方向、当前位置及返回行程须支持全部本批排液。选量须满足单段和 AT1 有符号位移边界。本步不重新分割已吸入批次。

上下文错误使用 AddIntakeError。任务及阶段错误返回 InvalidState；运行前提不足返回 PreconditionFailed；父节点或新节点不符返回 InvalidIdentity。

## 预算与任务候选

prepareAddTarget 接收任务、设备、本次时间及新传输节点。唯一目标预算沿用固定请求量和针筒标定，used_steps 等于累计已送量，reserved_steps 为 0。剩余预算须覆盖原本批脉冲。

成功候选将父阶段改为 Target，node_index 增加 1。原取液子进度替换为新的 Dispense 方向传输，位置为固定目标管，子阶段为 Lift。selected_steps 使用原 batch_steps，confirmed_steps 为 0。来源、批次及标定保持原值。完整依赖保留已结算药品库存依据。

唯一预算的 reserved_steps 设置为本批脉冲，used_steps 保持当前值。任务存储版本、task_version 和 progress_seq 各增加 1，updated_at 使用本次有效时间。候选通过任务 Schema 后复制并冻结。

## 闭合生命周期提交

AddLifecycleOperation 增加 PrepareTarget，业务值为 prepare_target。AddTargetCommitSchema 和 AddTargetRecordSchema 使用原 add_lifecycle_committed 事件。payload 保存设备身份及预期版本、父节点、新传输节点、本次时间和固定 null 的 action_result。

changes 恰好替换一个已有任务。关联固定任务、动作及操作 UUID，原生单元、代次、Pico 编号和成员字段沿用取液准备的清理规则。input_event_ids 和 settlement_keys 为空。

AddLifecycleCommitSchema 和 AddLifecycleRecordSchema 组合[已装配生命周期变体](<add-intake-commit.md#闭合契约>)，原取液 Schema 和记录格式保持原值。模拟业务联合改用生命周期联合。运行校验通过完整静态操作表选择具体类，分别编译草稿和记录。Schema 生成输出新目标变体及生命周期联合。

prepareAddTargetCommit 复用纯候选，父节点须匹配当前父进度。写入器按完整静态操作表装配目标匹配器。匹配器读取当前私存任务及设备，核对设备版本后重算完整草稿。预算、阶段、选量、依赖和全部替换须同值。

来源库存不参与本次替换或可用量选择。药品已在取液时扣减，本次依赖保留该结算依据。设备和针筒内容保持原值。

## 发布、重放与恢复

原写入队列串行核对当前实体。同步前保持 Aspirate/done 和零目标预算占用。同步成功后，只发布 Target/lift 任务及本批预算预留。同内容重试使用原回执，排队旧候选在前序发布后拒绝。

重放调用同一准备与匹配规则。合法哈希伪造预算、阶段或来源依赖仍须拒绝。同步失败保留此前已发布任务，并关闭后续普通提交。正式恢复中断原任务，已发布的目标预算占用保留。未提交的旧目标准备和重新指定提交 UUID 的旧候选均不能推进恢复后的实体。

## 验证

候选验证承接真实取液及抬针成功。核对原本批选量、新目标节点、预算预留及任务增量。输入副本修改不能改变候选。非 Done、错误确认量、内容、Z 安全高度、旧设备依赖及错误节点阻止准备。

独立模拟 Worker 完成清洗、来源定位、切阀、取液和抬针后提交目标批次。核对无新增设备发送、设备及库存原值、预算和完整重放。同内容重试、同步前不可见、同步失败及旧候选排队使用原写入器验证。

篡改阶段、目标、预算和来源依赖须在私存及合法哈希重放中拒绝。恢复覆盖尚未提交的旧准备，以及已发布预算的保留。回归原取液准备提交、抬针和加水生命周期。

运行类型检查、构建、Schema 生成和 lint。Vitest 按文件使用单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
