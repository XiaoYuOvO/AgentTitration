# 添加排液后安全抬针

[排液后抬针上下文](<../../src/application/actions/add-dispense-lift.ts>)按[安全抬针规格](<../spec/add-dispense-lift.md>)承接 Dispense/lift_after。Z 抬至安全高度 0 后，传输进入 Done。父添加保持 Dispense，[首次批次收尾](<add-batch-finish.md>)承接该进度。[父动作收尾](<add-completion.md>)承接全部后置清洗后的完成。[连续排液驱动](<add-dispense-driver.md>)串联目标定位至抬针。

## 已送量与空针筒

[共用目标上下文](<../../src/application/actions/add-target-context.ts>)通过 createDispenseLift 复用固定任务、当前批次、药品来源及标定校验。确认量等于本批选量，累计已送量包含此前各批及本批确认量。唯一预算的 used_steps 等于已送量，reserved_steps 为 0。原目标定位和排液入口保持确认前的预算规则。

AddDispenseLiftContext 浅继承共用上下文，create 限定 LiftAfter，createDone 限定 Done。当前液路和针筒依据须已知，针筒须已停止且版本有效。内容精确余量为 0，来源与批次须匹配传输。完整依赖保留已结算药品库存依据。

未知状态锁定暂停。针筒版本缺失先返回未就绪；随后核对停止、空内容和依赖。定位核心复核通信、许可、运动模式、Z 参考与能力及行程。

## 原定位提交

[抬针预留](<../../src/application/tasks/add-dispense-lift-transition.ts>)复用原定位单元。预留设置两级在途和 inflight_unit，Z 退为未知候选。成功结算核对当前两实体、原派发绑定及完整终态，再投影 Z 并刷新完整依赖。

父 node_index 增加 1，传输进入 Done。已送量、确认量和已用预算保持原值。针筒资源、空内容、液路及库存保持原值。

[零位移推进](<../../src/application/tasks/add-dispense-lift-advance.ts>)只接受 Advance 决策。已在安全高度且确认停止时，原单任务提交推进进度。停止未知时继续发送原 MZ0。需要运动而 Z 版本缺失时，原核心返回未就绪。

## 工厂、发送与恢复

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)为 Dispense 装配专用抬针和零位移类，查询保持未支持。私存匹配与重放通过该工厂重算完整替换值。

[抬针执行器](<../../src/application/tasks/add-dispense-lift-executor.ts>)浅继承 PositionExecutor。独立范围限定 Dispense/lift_after、当前任务版本、动作及原传输节点。目标定位及取液后抬针保持原范围。

预留刷盘后发送原运动，原登记和终态持久化后发布结算。UNKNOWN 或结算同步失败保留抬针预留和空针筒。正式恢复中断任务，保留已用预算和未决影响，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/add-dispense-lift.test.ts>)承接实际排液候选，核对安全高度、Done 及预算原值。关键前提覆盖已送量、确认量、预算、空内容和旧依赖。零位移、MZ0 及缺失版本分别验证。错误绑定、UNKNOWN 和变化的当前实体阻止结算。

[发送及持久化测试](<../../tests/application/add-dispense-lift-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/add-dispense-lift.ts>)串联药品取液、目标定位、排液及抬针。完整重放核对 Z、空针筒、预算和库存。

零位移用例通过原模拟初始化和任务进度记录准备声明状态。Z 已停止在 0，运动版本为空。实际执行器只提交任务，私存及完整重放核对设备、库存、已用预算和来源原值。预算及来源篡改另经实时私存和合法哈希重放拒绝。

运动预留与结算分别伪造预算、来源库存版本及下一阶段。测试确认修改成功且草稿符合 Schema，再核对私存和合法哈希重放拒绝。每次实时检查前发送原 PING；各阶段前缀在设备发送结束后重放。

故障覆盖同步前零发送、结算同步失败及 UNKNOWN。恢复用例先保存真实抬针预留及成功事实，截留结算。恢复后核对已用预算、两级在途及未决影响，并拒绝旧成功结算。

首轮通过 7 个文件、46 项测试，覆盖原目标排液、目标定位和取液后抬针。补齐零位移入口后，第 2 轮通过受影响的 2 个文件、13 项测试。第 2 轮仅修改测试和夹具。类型检查、构建及 115 份 Schema 生成通过。lint 为 0 条错误、106 条复杂度警告。
