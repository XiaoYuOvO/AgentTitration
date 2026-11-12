# 添加首次目标排液泵

[添加排液上下文](<../../src/application/tasks/add-dispense-pump-context.ts>)按[排液泵规格](<../spec/add-dispense-pump.md>)承接 Dispense/pump。完整成功后确认本批目标用量，精确排空针筒，进入 Dispense/lift_after。父动作仍未完成，[安全抬针](<add-dispense-lift.md>)及[批次收尾](<add-batch-finish.md>)承接后续进度。[连续排液驱动](<add-dispense-driver.md>)串联目标定位至抬针。

## 本批药品与命令

[共用目标上下文](<../../src/application/actions/add-target-context.ts>)通过 createDispense 捕获固定定义和冻结的当前两实体。原 create 继续限定 Target，保留目标定位和排液阀的原门禁。

上下文核对当前批次、固定目标、药品来源及唯一预算。selected_steps 等于本批量，确认量为 0。预算 used_steps 等于累计已送量，reserved_steps 等于本批量。完整依赖保留取液时捕获的药品库存依据。

本次决策复核针筒内容和精确体积。XYZ 须停止在固定目标位置及深度。针筒参考、版本、能力及停止依据须有效，阀输出须等于固定排液输出。[共用排液命令](<../../src/application/actions/syringe-dispense-command.ts>)核对方向、行程、速度和期限。

## 两实体预留与结算

[添加排液预留](<../../src/application/tasks/add-dispense-pump-transition.ts>)构造原 PMOVE SYRINGE 单元。成员关联药品来源、批次和标定，目标为固定目标管。预留设置两级在途，保持 Dispense/pump 和预算占用。针筒位置、计数、停止及内容退为未知候选。

成功结算核对当前两实体与原预留，并使用原事实及派发绑定。只接受完整带符号脉冲和递增版本。[共用液量投影](<../../src/application/tasks/pump-transition-support.ts>)从原液路基值精确扣减本批体积，保留药品来源及原证据。

任务确认本批已送量，子确认量等于选量。唯一预算将本批量从预留转入已用。结算清空两级在途，增加父 node_index，进入 LiftAfter。完整依赖刷新并保留药品库存版本。库存保持原值。

## 工厂、发送与恢复

[完整泵工厂](<../../src/application/tasks/pump-reservation.ts>)按动作和添加父阶段分派。Dispense 创建添加排液预留，加水继续创建原类。[私存匹配器](<../../src/infrastructure/persistence/business-pump-matching.ts>)和重放通过相同工厂重算全部替换值。pump 操作及两实体日志格式沿用原契约。

[添加排液执行器](<../../src/application/tasks/add-dispense-pump-executor.ts>)浅继承[共用发送核心](<../../src/application/tasks/pump-executor.ts>)。专用范围核对当前 Dispense、任务版本、动作身份和传输节点。预留刷盘后发送原单元，原登记及终态持久化后再提交结算。

UNKNOWN 或结算同步失败保留原预算占用及两级预留，执行器阻止后续发送。正式恢复中断任务，保留在途及未决影响，原成功结算不能推进恢复后的状态。

## 验证入口

[候选测试](<../../tests/application/add-dispense-pump.test.ts>)核对固定带符号命令、药品身份、精确空针筒及预算结算。等价分数与反向配置分别核对。错误预算、阶段、内容、阀输出和依赖阻止预留。未完成全部脉冲、旧版本和 UNKNOWN 阻止成功结算。

[发送及持久化测试](<../../tests/application/add-dispense-pump-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/add-dispense-pump.ts>)串联清洗、药品取液、目标定位及排液阀。原 PMOVE 排出本批后，完整日志重放核对已送量、预算、针筒和库存。

两阶段分别伪造预算、来源库存版本或下一阶段。每次检查前发送原 PING，并验证修改成功且草稿符合 Schema。实时私存及合法哈希重放均须拒绝。各阶段日志前缀在设备发送结束后重放。

故障覆盖同步前零发送、结算同步失败及 UNKNOWN。恢复用例保存真实预留、登记和成功事实，截留结算。恢复后的预算及两级在途保留，原操作进入未决影响，旧成功结算拒绝。

第 2 轮通过 6 个文件、78 项测试，其中新增 13 项。回归覆盖添加目标阀、原加水排液发送、泵私存提交及完整加水驱动。类型检查、构建及 115 份 Schema 生成通过。lint 为 0 条错误、105 条复杂度警告。共用核心另通过原加水候选、私存、发送和完整驱动的 83 项兼容测试。
