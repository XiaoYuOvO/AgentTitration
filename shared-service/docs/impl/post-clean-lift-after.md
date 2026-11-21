# 添加后置清洗末次抬针

[后置抬针执行器](<../../src/application/tasks/post-clean-lift-after-executor.ts>)按[末次抬针规格](<../spec/liquid-path-and-cleaning.md>)承接后置双泵完整成功。Z 回到安全高度 0 后，清洗进入 Done，父添加保持 PostClean 和未完成。已送量、已用预算及库存保持原值。

## 上下文和完整依赖

[PostCleanContext](<../../src/application/actions/post-clean-position.ts>)增加 createLiftAfter，限定最后一次循环的 LiftAfter 和空期限。入口共用固定添加身份、全量及唯一预算检查，并复用固定清洗液及 WATER 来源匹配。

[PostCleanLiftAfterContext](<../../src/application/actions/post-clean-lift-after.ts>)浅继承清洗定位上下文，使用 parallelPumpDependencyVersions 刷新完整依赖。原 LiftAfterHandler 检查空针筒、两泵已知位置及确认停止，再调用共用定位核心。前后置属性分别核对固定次数，均只允许最后一次循环。

共用来源保留 1 份捕获依赖，独立来源保留 2 份。定位不改动库存版本。两泵或内容未知时锁定，已知非空、未停止及旧 WATER 依赖返回前提失败。

## 原定位提交与发送

[清洗定位预留](<../../src/application/tasks/clean-position-transition.ts>)增加 createPostLift。预留继续保存两级在途及未知 Z 候选，完整 MZ 成功后确认 Z 为 0，并清除在途。MZ 终态给出新 Z 版本，结算保留原 WATER 和来源依据。

[零位移推进](<../../src/application/tasks/post-clean-lift-advance.ts>)只在 Z 为 0 且停止已确认时发布单任务候选。停止未知时保留 MZ0，其他版本、参考及行程条件由原运动核心检查。

[定位阶段工厂](<../../src/application/tasks/position-reservation.ts>)按完整 CleanStage 表选择初始后置定位、末次抬针及未支持类。私存和重放使用同一工厂重建预留及原基值结算。原初始后置和前置范围保持原值。

[专用发送范围](<../../src/application/tasks/position-executor-scope.ts>)限定 PostClean/LiftAfter 和当前任务身份。执行器复用预留同步、原意图、登记及终态保存。Done 由[父动作收尾](<add-completion.md>)承接。

同步失败保留原发布状态。UNKNOWN 保留原预留和未知 Z。正式恢复中断任务并保留旧在途，库存及已用预算保持原值，旧成功结算拒绝。

## 验证入口

[候选测试](<../../tests/application/post-clean-lift-after.test.ts>)覆盖共用及独立来源、末次 MZ、零位移、未知停止及原依赖。中间循环和来源失配拒绝准备。

[发送与恢复测试](<../../tests/application/post-clean-lift-after-executor.test.ts>)通过[独立模拟夹具](<../../tests/fixtures/post-clean-lift-after.ts>)串联后置定位、取排液、原期限等待及双泵。计划和进度的次数在初始化前固定为 1。

实际 MZ 成功后核对完整重放、空针筒、两泵、库存和预算。预留与结算中的预算、来源、WATER 版本及下一阶段篡改均经私存和合法哈希重放拒绝。故障覆盖同步前零发送、两阶段同步失败、UNKNOWN 及恢复后旧结算拒绝。

零位移用例在初始化前固定后置废液位深度为 0。实际 advance 只更新任务，设备、库存、预算及完整依赖保持原值，发送次数为 0。预算、来源版本、WATER 版本和下一阶段的 4 种篡改均经私存和合法哈希重放拒绝。

两阶段注入用例在每次候选前发送原 PING，遵守模拟器 3000 ms 心跳期限。[定位提交回归](<../../tests/persistence/position-effect-commit.test.ts>)按当前 Source 分派断言缺少传输进度时的 TransferPositionError。

经用户授权，第 4 轮关键验证通过 9 个文件、94 项测试，其中新增末次抬针测试 15 项。类型检查、构建及 117 份 Schema 生成通过。lint 为 0 条错误、113 条复杂度警告。

[后置连续驱动](<post-clean-driver.md>)已串联液路循环及末次抬针。[多循环液路交接](<post-clean-cycle.md>)保持期间废液深度。[父动作收尾](<add-completion.md>)承接清洗 Done。
