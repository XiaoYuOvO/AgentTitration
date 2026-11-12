# 独立清洗定位预留与结算

[独立清洗预留](<../../src/application/tasks/standalone-clean-position-transition.ts>)将[定位候选](<standalone-clean-position.md>)接入任务、设备两实体提交，遵守[预留与结算规格](<../spec/standalone-clean-position-transition.md>)。初始抬针、废液位平移和下针分别复用原 MZ/MXY 单元及成功事实投影。

## 候选与私存重算

StandaloneCleanPositionReservation 捕获固定任务及运动前设备。预留保持原独立父阶段，将 pending_unit_id 和 inflight_unit 关联到同一单元；成功后进度保存在 unit.next_progress。参与资源的位置与停止依据由共用预留函数退为未知候选。预算、库存和液路保持原值。

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)为 clean 装配具体工厂，create 选择独立预留构造器，query 和 advance 选择[专用查询与纯推进入口](<standalone-clean-position-executor.md>)。既有加水、添加及振荡工厂保持原分派。

[定位私存匹配](<../../src/infrastructure/persistence/business-position-matching.ts>)从当前实体重算预留，并保存原运动前基值。成功结算通过原意图、登记与观测链核对实际事实，再调用同一构造器重算。结算使用投影后的设备刷新完整初始清洗依赖，清空在途并推进阶段。候选统一经过原 Schema 校验、同步发布与重放。

## 验证入口

[定位提交测试](<../../tests/persistence/position-effect-commit.test.ts>)使用真实 JournalWriter 和内存日志文件，覆盖独立清洗 3 个定位阶段的预留、完整成功事实、结果值及重放。其他关键路径验证父进度和单元下一进度篡改、缺登记、UNKNOWN、刷盘前不可见、同步失败，以及未结算恢复后的中断与旧结算拒绝。

[独立清洗夹具](<../../tests/fixtures/standalone-clean-position.ts>)使用自身废液位、深度和循环次数，并重算修改后的规范快照哈希。

第 1 轮全部通过：定位提交 38 项（含独立清洗 10 项）、独立清洗决策 16 项、原清洗预留 8 项，共 62 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、129 条复杂度警告，与本增量基线相同。独立静态审查未发现确定实现缺陷或主要调用路径的关键覆盖缺口。

[定位执行器](<standalone-clean-position-executor.md>)已接通检查、零位移推进、新鲜查询及设备派发。[连续驱动](<standalone-clean-driver.md>)串联后续液路，[正式运行时](<runtime-clean-service.md>)通过应用服务完成独立清洗。
