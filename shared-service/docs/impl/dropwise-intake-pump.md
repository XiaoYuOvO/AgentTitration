# 滴加来源取液泵

[取液上下文](<../../src/application/tasks/dropwise-intake-pump-context.ts>)按[来源取液规格](<../spec/dropwise-intake-pump.md>)承接 Aspirate/pump，将来源补取保存为三实体预留，完整成功后进入 Aspirate/lift_after。固定份量、份内和累计已送量、批次及预算保持原值。

## 来源和体积

[来源上下文](<../../src/application/actions/dropwise-source-context.ts>)以 createAspirate 捕获当前取液，原 create 继续限定 Source。两个入口共用当前任务、固定分份和预算、active 网格来源、批次、标定及唯一库存捕获核对。

当前内容允许为空或同来源同批、不足一个完整脉冲的分数余液。取液上下文核对完整设备依赖，库存版本与前序捕获匹配。XYZ 须具有有效参考、已知位置和已确认停止依据，位于固定来源深度；阀输出为取液配置。

[共用网格来源函数](<../../src/application/tasks/source-intake-pump-support.ts>)负责唯一已知库存、精确体积增减，以及带资源方向的 PMOVE 命令。命令沿用固定速度、期限、行程和单段边界。

新取体积 amount 由 selected_steps 与完整标定计算。内容 contents_after 为原余液加 amount，容量检查使用 contents_after。库存占用、扣减和释放只使用 amount，防止原分数余液再次计入来源库存。

## 预留与结算

[来源取液预留](<../../src/application/tasks/dropwise-intake-pump-transition.ts>)复用原针筒运动单元和三实体变更。预留保存父、传输子在途和完整下一进度；针筒运动及内容退为未知候选，来源库存增加本次占用。

成功结算要求当前三实体等于预留，原 PMOVE 请求、发送及板增量完整，身份、通信代次、资源版本和持久化回执匹配。库存扣减并释放本次占用，针筒内容确认 contents_after，液路建立 Dropwise 的同来源依据。last_completed_action 保持原值。

结算清空在途，刷新设备及结算后库存依赖。父 node_index 增加 1，传输确认脉冲等于选量并进入 LiftAfter。

## 发送和恢复

[静态取液工厂](<../../src/application/tasks/intake-pump-reservation.ts>)通过完整 DropwiseStage 表仅为 Aspirate 装配新预留。[执行器](<../../src/application/tasks/dropwise-intake-pump-executor.ts>)浅继承原 IntakePumpExecutor，使用独立滴加范围和当前捕获的库存身份。

私存及重放从当前状态和原 intake_before 经同一工厂重算预留和成功候选。预留刷盘后才发送，原终态持久化后才能结算。同步失败与 UNKNOWN 保留此前发布状态并阻塞。正式恢复保留未决库存和占用，旧成功结算不能推进恢复后的实体。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-intake-pump.test.ts>)覆盖空内容、分数余液、正负方向、非整数标定和有理数库存、原占用保留，以及前提、事实和三实体变化拒绝。第四份中途补取用例验证原份下标、份内及累计已送量、批次和预算保持，只按本次 16 脉冲处理库存。

[发送与持久化测试](<../../tests/application/dropwise-intake-pump-executor.test.ts>)从真实检查、来源准备、独立模拟 Pico 定位和取液阀开始，覆盖取液成功及完整重放和原回执；预留同步前查询及零发送；旧版本、父节点及添加范围拒绝；私存和合法哈希重放对份进度、库存篡改的拒绝；两阶段同步失败、UNKNOWN 及正式恢复后的旧结算拒绝。

当前验证通过：纯候选 9 项、模拟取液泵执行 8 项、原添加候选 7 项和执行 6 项、加水取液执行 18 项及滴加阀执行 9 项，共 57 项关键测试与回归。首轮 56 项全部通过；第二轮只复核补充后的纯候选 9 项和类型检查，均通过。构建、139 份契约生成及 lint 通过，lint 为 0 错误、141 条警告。

[来源安全抬针](<dropwise-intake-lift.md>)承接 LiftAfter，保留精确内容并完成至 Done。完整串联由[取液驱动](<dropwise-intake-driver.md>)负责，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
