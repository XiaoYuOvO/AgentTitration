# 默认单循环清洗末次抬针

[清洗定位上下文](<../../src/application/actions/clean-position.ts>)已接入默认单循环的 lift_after，遵守[末次抬针规格](<../spec/clean-lift-after.md>)。双泵完整成功后，原定位执行器将 Z 抬至 0，再发布 clean_progress.done。抬针结算后父添加保持 PreClean。随后通过[父添加推进](<clean-parent-advance.md>)交接到 Source。

## 阶段及依赖

静态处理器表增加 LiftAfterHandler，复用原 PositionMotionContext 的 lift_after。初始废液位定位沿用原依赖规则，末次抬针保留 WATER 资源版本和原来源依据。

[共用依赖构造](<../../src/application/actions/water-transfer-dependencies.ts>)提供 parallelPumpDependencyVersions。[双泵上下文](<../../src/application/tasks/clean-parallel-context.ts>)和末次抬针共用该函数。来源相同时保留 1 份捕获依据，来源独立时保留 2 份。

当前决策要求已知空针筒、两泵已知位置及停止依据。两泵未知或设备存在未决影响时，决策返回锁定暂停。非空、未停止或依赖失配时，决策返回普通暂停。

处理器核对默认单循环、已清空的期限及固定来源元数据。来源和库存身份须匹配来源库存模型，库存版本保留原捕获值。当前 Z 已为 0 且停止已确认时，原纯进度入口直接发布 done；Z 停止未知时仍生成 MZ0。

## 原预留与成功发布

[清洗定位预留](<../../src/application/tasks/clean-position-transition.ts>)保存运动前 CleanPositionContext。预留仍只更改任务和设备，并将 Z 物理依据退为未知候选。

完整原结果通过身份及回执检查后，共用投影恢复 Z 位置和停止依据。结算按原上下文的阶段刷新依赖，保留 WATER 版本及来源依据。私存匹配器和重放继续通过同一构造器重算。

成功后清空两级在途，进入清洗 done。两泵、液路、库存和预算保持原值。保存或结算失败时，原执行器保留预留并阻塞后续发送。

## 验证

[末次抬针测试](<../../tests/application/clean-lift-after.test.ts>)复用[完整双泵结算夹具](<../../tests/fixtures/clean-lift-after.ts>)。测试覆盖共用及独立来源、MZ 到 0、两级在途和来源依赖保持。零位移推进与停止未知的 MZ0 分别验证。

独立模拟 Pico Worker 串联取液、原期限等待、排液阀、双泵及末次抬针。主路径核对空针筒、库存和预算原值，并完整重放。私存拒绝丢失来源或篡改阶段的结算。同步失败保留原预留及库存，并阻塞后续发送。

第 1 轮通过 4 个文件、45 项测试，其中末次抬针新增 9 项。回归覆盖初始清洗定位、定位预留及双泵发送。共用依赖构造另通过 42 项兼容测试。

类型检查、构建及 109 份 Schema 生成通过。lint 为 0 条错误、97 条复杂度警告。
