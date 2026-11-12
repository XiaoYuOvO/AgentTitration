# 添加取液后安全抬针

[抬针上下文](<../../src/application/actions/add-intake-lift.ts>)按[安全抬针规格](<../spec/add-intake-lift.md>)承接 Aspirate/lift_after。完整成功后 Z 为安全高度 0，传输进入 Done。父添加保持 Aspirate，[首次目标批次准备](<add-target-preparation.md>)随后生成目标传输和预算预留。[连续取液驱动](<add-intake-driver.md>)已串联来源定位至抬针，并交给目标排液。

## 内容与当前依据

[共用来源上下文](<../../src/application/actions/add-source-context.ts>)通过 createIntakeLift 捕获已确认批次。原来源定位和取液入口继续要求确认量为 0。新入口要求确认量等于选量，沿用当前批次、固定来源及累计预算校验。

AddIntakeLiftContext 只接受 LiftAfter。未知液路、针筒位置或停止依据返回锁定暂停。已知内容须匹配传输来源和批次，精确体积须等于本批确认脉冲的名义体积。等价分数通过原有理数运算比较。完整依赖及针筒停止状态在本次决策中复核。

## 运动与两实体提交

决策调用原 nextTransferPosition。非零高度执行 MZ，安全高度且停止已确认时只推进任务。停止未知时仍执行 MZ0。Z 参考、能力、行程、许可及版本沿用原定位核心。

[抬针预留](<../../src/application/tasks/add-intake-lift-transition.ts>)复用原定位单元和两实体构造函数。原任务、设备及专用上下文提供结算基值。预留设置父和子在途，Z 物理状态退为未知候选。

原完整成功终态刷盘后，结算投影 Z、清空在途并刷新完整依赖。药品库存捕获版本随依赖保留。针筒内容、针筒资源和液路元数据保持原值。库存与预算保持原值。

[零位移推进](<../../src/application/tasks/add-intake-lift-advance.ts>)只接受 Advance 决策。原 PositionAdvance 草稿提供单任务替换，当前设备版本由私存匹配器复核。

## 发送、重放与恢复

[定位工厂](<../../src/application/tasks/position-reservation.ts>)在原完整 AddStage 表内装配 Aspirate 抬针类。该类提供预留和零位移推进，查询保持未支持语义。

[抬针执行器](<../../src/application/tasks/add-intake-lift-executor.ts>)复用 PositionExecutor。专用范围要求 Aspirate/lift_after，并核对当前任务版本和传输子节点。

原定位匹配器从当前私存和原运动基值重建候选。预留刷盘后才发送，登记和终态持久化后才发布结算。UNKNOWN 或结算同步失败保留原预留和药品内容。正式恢复将药品内容保存为待核对候选，原抬针结算保持拒绝。

## 验证入口

[候选测试](<../../tests/application/add-intake-lift.test.ts>)承接完整取液候选。测试覆盖安全高度、零位移、MZ0 及等价分数。错误内容、确认量及旧依赖阻止推进。未知结果、错误身份及当前设备变化阻止成功结算。

[发送及持久化测试](<../../tests/application/add-intake-lift-executor.test.ts>)使用[独立 Worker 夹具](<../../tests/fixtures/add-intake-lift.ts>)。模拟流程完成清洗、准备、定位、切阀和取液后执行抬针，并完整重放日志。同步前保持原实体且零发送。

篡改用例核对两阶段的来源依赖及下一父阶段。私存及合法哈希重放均拒绝伪造候选。同步失败和 UNKNOWN 保留原预留。正式恢复保存药品内容候选，并拒绝原成功结算。

经批准的追加验证通过 7 个文件、51 项测试，其中新增 12 项。针筒资源版本缺失时，先返回 device_not_ready，再比较完整依赖；对应回归保留原捕获依赖。回归覆盖原来源定位、来源取液及清洗末次抬针。类型检查、构建及 111 份 Schema 生成通过。lint 为 0 条错误、102 条复杂度警告。新增前提校验方法的复杂度为 12，超过警告阈值 10。
