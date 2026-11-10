# 固定水源取液安全抬针

[定位状态](<../../src/application/tasks/water-position-state.ts>)接入[取液安全抬针规格](<../spec/water-intake-lift.md>)。取液准备提交后的 source/lift 通过原定位执行器进入 source/valve。安全抬针保留预算、库存和液路。

## 决策与依赖

waterPositionProgress 共用任务、动作、来源和标定校验。取液与排液使用 TransferDirection 静态完整处理器表，分别复核父子阶段。取液要求选量等于本批脉冲，已确认量为 0，来源依赖匹配固定快照。

IntakePositionHandler 复用 WaterLifecycleContext，复核预算和针筒状态。决策前完整比较当前位置、针筒资源、阀及液路版本。来源与库存依赖保留准备时的值。实际泵预留仍须从当前库存复核可用量。

[通用定位决策](<../../src/application/actions/transfer-position.ts>)提供 nextTransferSafetyLift。受控上下文只核对安全抬针所需前提，复用原 ZPositionHandler。该入口采用安全高度 0，无需来源格位坐标。非零高度生成 MZ；已在安全高度时返回 advance。

SafetyLiftHandler 的下一子阶段为 valve。排液继续使用原阶段处理器和目标坐标，查询入口继续限定排液定位。

## 提交与故障

[非零预留](<../../src/application/tasks/water-position-transition.ts>)和[零位移候选](<../../src/application/tasks/water-position-advance.ts>)共用 waterPositionDecision。定位提交匹配器从当前私存重建预留，成功结算仍核对原事实链。零位移匹配器从当前私存设备重算单任务替换。

成功结算通过 waterPositionDependencies 刷新设备依赖。取液同时保留来源、批次、来源版本及库存实体版本。任务保持 source，子阶段进入 valve。预算、库存、针筒内容及阀输出保持原值。

预留同步成功后才派发。结算同步失败时，任务保留 source/lift 在途单元，Z 位置保留未知候选。零位移同步失败时保留原任务。两种失败都使执行器阻塞后续请求。

## 验证入口

[取液抬针测试](<../../tests/application/water-intake-lift.test.ts>)从已提交取液准备起步。独立模拟 Pico Worker 验证非零抬针及安全高度零位移。测试核对直接进入 valve、来源库存依赖保留及完整日志重放。

拒绝测试覆盖失效设备与针筒依赖、错误来源及预算不符。私存和合法哈希重放均拒绝丢失来源依赖的候选。故障测试覆盖预留同步失败、结算同步失败及零位移同步失败。

关键验证覆盖 9 个文件、117 项测试，全部通过。取液抬针的 7 项测试均通过。回归包含通用定位、原目标定位与查询、零位移、排液驱动及定位和取液准备提交。

类型检查、构建及 101 份 Schema 生成通过。lint 为 0 条错误、80 条复杂度警告。[取液阀切换](<water-intake-valve.md>)已接入；针筒取液与库存结算仍待接入。服务准入保持全等待和单 UV。
