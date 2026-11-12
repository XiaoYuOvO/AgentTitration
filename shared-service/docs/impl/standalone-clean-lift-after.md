# 独立清洗末次抬针

[专用上下文](<../../src/application/actions/standalone-clean-lift-after.ts>)、[定位预留与结算](<../../src/application/tasks/standalone-clean-lift-after-transition.ts>)、[纯推进](<../../src/application/tasks/standalone-clean-lift-after-advance.ts>)及[执行器](<../../src/application/tasks/standalone-clean-lift-after-executor.ts>)落实[末次抬针规格](<../spec/standalone-clean-lift-after.md>)。全部循环结束后，Z 回到安全高度 0，独立父进度进入 Done，completed 保持 false。[进度契约](<../../../contracts/src/action-progress.ts>)将 Done 纳入 Clean 的活动阶段，以保存抬针结果；原 Done/completed=true 仍表示父动作已完成。

## 当前前提与定位提交

上下文限定末次 LiftAfter 和空期限，复核独立父身份、运行状态及空在途。共用来源检查核对清洗液和 WATER 的来源、批次、来源版本及库存身份。依赖使用 parallelPumpDependencyVersions，保留双泵和两种来源的库存版本。

未知内容或泵状态返回锁定暂停；非空针筒、已知未停止、失配来源或完整依赖阻止抬针。原 PositionMotionContext 检查设备许可、同步、参考、行程和 Z 版本。MZ 回到 0；已知停止的零位移只推进任务，Z 停止未知时仍创建 MZ0。

运动预留直接维护独立父单层在途，保持 LiftAfter 并将 Z 退为未知候选。完整成功复用原 MZ 事实及设备投影，清除在途，进入 Done，刷新完整双泵依赖。原液路、库存、预算、双泵和循环保持原值。

[定位静态工厂](<../../src/application/tasks/position-reservation.ts>)在 Clean 下按完整 CleanStage 表分派。初始四阶段保持原实现，LiftAfter 选择专用运动或纯推进，查询未支持。私存匹配和重放通过同一工厂重建预留、原基值结算或纯推进，日志格式保持原值。

## 发送、故障与恢复

专用执行器浅继承 PositionExecutor，使用独立 Clean/LiftAfter 范围。初始定位及查询拒绝抬针阶段。预留刷盘成功后才发送，结算刷盘前保留原预留。同步失败或 UNKNOWN 保留原在途及未知 Z。正式恢复中断任务并保留设备未决影响，拒绝旧成功结算。

## 验证入口

[运行夹具](<../../tests/fixtures/standalone-clean-lift-after.ts>)通过实际 AT1 和独立模拟 Pico 完成两次取液、等待、排液阀及双泵，再执行末次抬针。初始化前可将废液深度固定为 0，下针采用原零位移规则。

[主要测试](<../../tests/application/standalone-clean-lift-after.test.ts>)覆盖共享及独立来源的实际 MZ、已知零位移推进、中间循环和错误请求拒绝、来源及 WATER 依赖失配、私存与合法哈希重放篡改、同步门禁与失败、UNKNOWN，以及恢复后旧结算拒绝。

[停止未知夹具](<../../tests/fixtures/standalone-clean-mz0.ts>)从已完成两次液路的内容创建独立声明的初始状态，以新 Pico Worker 参考和新权威日志复核 Z=0、停止未知时的完整 MZ0 路径。该路径要求纯推进拒绝、实际 MZ0 预留与成功结算、Done 未完成及完整重放。声明仅用于独立测试夹具。

未知内容、双泵位置或停止未知、缺资源版本、非空及已知未停止使用实际末次输入作负向验证，核对对应暂停类型、执行器普通拒绝、零发送及原状态保留。

当前验证覆盖独立抬针 12 项及相关回归 41 项，合计 53 项均有通过结果。MZ0 单用例在用户明确授权的追加验证中通过，其他 11 项抬针及 41 项回归沿用已通过结果。类型检查、构建及 131 份 Schema 生成通过，lint 为 0 条错误、134 条复杂度警告。静态审查未确认实现缺陷；审查提出的安全前提负例及实际 MZ0 持久化覆盖均已补齐。

[连续驱动](<standalone-clean-driver.md>)已组织全部循环及末次抬针，返回后由调用方提交[父动作收尾](<standalone-clean-completion.md>)，保存完整结果与液路完成动作。[单 Clean 服务受理](<service-clean.md>)已装配完整清洗和父收尾；[正式运行时](<runtime-clean-service.md>)已显式发布 single_clean。
