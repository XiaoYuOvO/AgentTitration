# 滴加取液后的安全抬针

[抬针上下文](<../../src/application/actions/dropwise-intake-lift.ts>)按[安全抬针规格](<../spec/dropwise-intake-lift.md>)承接 Aspirate/lift_after。Z 抬至安全高度 0 后，来源传输进入 Done；份进度、预算、针筒内容和来源库存保持原值。

## 已确认取液与内容

[共用来源上下文](<../../src/application/actions/dropwise-source-context.ts>)增加 createIntakeLift，限定父阶段 Aspirate，确认脉冲等于选量。原来源定位和泵入口仍要求确认量为 0，固定分份、来源、批次、标定及预算核对共用。

专用抬针上下文要求针筒内容、位置及停止依据已知，设备无未决影响，针筒停止且资源版本有效，完整 intake 依赖与当前设备同值。

实际内容减去确认脉冲的名义体积后，差额须非负且不足一个完整标定脉冲，总内容须在容量内。来源与批次必须匹配；精确有理数比较接受等价表示。该检查允许取液前保留的分数余液，同时拒绝少取体积和多出完整脉冲的内容。

## 运动、预留与结算

运动沿用 nextTransferPosition 的 LiftAfter。非零 Z 位移使用 MZ；安全高度已停止时只推进任务，停止未知时使用 MZ0。新入口沿用原定位参数、行程和版本检查。

[抬针预留](<../../src/application/tasks/dropwise-intake-lift-transition.ts>)保存完整下一进度和父、子在途，将 Z 退为未知候选。完整成功事实匹配原单元、身份、通信代次和资源版本后，结算清空在途、刷新完整 intake 依赖并进入 Done。

[零位移推进](<../../src/application/tasks/dropwise-intake-lift-advance.ts>)复用单任务 position_advance。两条路径都保留针筒资源、完整液路及来源库存。

## 工厂与发送

[完整定位工厂](<../../src/application/tasks/position-reservation.ts>)为 DropwiseStage.Aspirate 装配专用抬针类，提供运动和零位移推进，查询保持未支持。Source 仍使用来源定位。

[执行器](<../../src/application/tasks/dropwise-intake-lift-executor.ts>)复用 PositionExecutor，独立范围限定当前版本、Aspirate/lift_after 和原传输子节点。预留刷盘后才发送；私存和重放经同一工厂重建完整候选。

UNKNOWN 或同步失败保留此前发布状态，已确认针筒内容和库存保持原值。正式恢复中断任务并保留原内容候选，旧成功结算不能推进恢复后的实体。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-intake-lift.test.ts>)承接实际泵成功候选，覆盖空与分数余液、第四份非零进度、等价有理数、安全高度推进和 MZ0、未知依据及内容失配，以及事实、身份和实体变化拒绝。

[发送及持久化测试](<../../tests/application/dropwise-intake-lift-executor.test.ts>)从真实检查、准备、独立模拟 Pico 来源定位、阀和泵开始，覆盖抬针成功、完整重放、同步前零发送及范围拒绝、私存和合法哈希重放对份量与依赖篡改的拒绝、两阶段同步失败、UNKNOWN 及恢复后拒绝旧结算。

当前验证通过：滴加抬针纯候选 7 项、执行及重放 8 项、滴加取液泵执行 8 项、原添加抬针候选 6 项和执行 6 项、后置清洗抬针执行 10 项，共 45 项关键测试及回归。第一轮前 5 个文件共 35 项通过，最后一项因测试路径错误未执行；第二轮仅补跑正确的后置清洗抬针文件，10 项通过。类型检查、构建、139 份契约生成及 lint 通过；lint 为 0 错误、142 条警告，新增抬针前提检查有 1 条复杂度警告。

[目标准备](<dropwise-target-preparation.md>)通过 createDone 承接已完成的来源传输，按当前份剩余量选择排液并预留预算。完整串联见[滴加父驱动](<dropwise-driver.md>)，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
