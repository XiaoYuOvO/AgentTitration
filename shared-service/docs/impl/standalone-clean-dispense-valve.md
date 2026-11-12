# 独立清洗首次排液阀

[专用上下文](<../../src/application/actions/standalone-clean-dispense-valve-context.ts>)、[预留与结算](<../../src/application/tasks/standalone-clean-dispense-valve-transition.ts>)及[执行器](<../../src/application/tasks/standalone-clean-dispense-valve-executor.ts>)落实[排液阀规格](<../spec/standalone-clean-dispense-valve.md>)。当前循环的原期限等待到期后，独立清洗实际切阀，完整成功进入 ParallelDispense。

## 当前前提与提交

上下文核对独立父身份、当前合法循环、空期限与单层空在途。固定清洗来源、批次和来源版本须匹配唯一捕获依赖，库存身份须等于来源身份。共用内容检查按独立取液脉冲与针筒标定核对精确清洗液量。XYZ 须位于固定废液位，完整设备依赖及阀版本须有效。

命令使用 standalone_clean.dispense_us 和 valve_settle_ms。预留保持 DispenseValve，设置单层在途并将液路及阀退为未知。成功后从阀操作前基值投影，清除在途，更新节点下标和完整依赖，保留原来源库存依赖。针筒内容、设备运动资源、库存、预算及循环保持原值。

[阀静态工厂](<../../src/application/tasks/valve-reservation.ts>)在 Clean 下按完整 CleanStage 表选择取液或排液专用预留；其他阶段保持未支持。原私存匹配、事实关联及重放均调用该工厂重算。发送核心沿用原预留刷盘、意图、登记、原观察保存及成功结算。

[专用执行范围](<../../src/application/tasks/valve-executor-scope.ts>)核对任务版本、动作及父节点，将独立身份和共用内容错误作为普通拒绝。前提恢复后同一实例可继续执行。UNKNOWN 和结算失败保留原预留；正式恢复中断任务并保留未知液路及在途，拒绝旧结算。

## 验证入口

[独立排液阀测试](<../../tests/application/standalone-clean-dispense-valve.test.ts>)通过实际 AT1 和独立模拟 Pico 串联定位、取液阀、取液泵、原期限等待及排液阀。[运行夹具](<../../tests/fixtures/standalone-clean-dispense-valve.ts>)在初始化前固定 1775 μs 排液输出及 41 ms 稳定时间，与前后置策略区分。

关键路径覆盖完整成功和重放、准备拒绝后续用、两阶段下一进度及来源依赖篡改、合法哈希重放拒绝、预留及结算同步前可见性、同步失败、UNKNOWN，以及正式恢复后旧结算拒绝。

当前关键验证通过独立排液阀 8 项、前置清洗阀 8 项、后置排液阀 8 项、独立取液阀 9 项和独立等待 7 项，合计 40 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、132 条复杂度警告，其中新增专用上下文创建复杂度为 14，高于现有阈值 10。只读静态审查未发现确定缺陷或主要路径关键覆盖缺口。

[首次双泵](<standalone-clean-parallel-pump.md>)已承接 ParallelDispense，完整成功确认空针筒、结算 WATER 库存并进入 LiftAfter。[循环交接](<standalone-clean-cycle.md>)已接通，各次合法循环复用排液阀入口。[连续驱动](<standalone-clean-driver.md>)串联各次液路与末次抬针，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
