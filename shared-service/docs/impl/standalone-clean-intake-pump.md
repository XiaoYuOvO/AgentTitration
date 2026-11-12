# 独立清洗首次取液与原期限

[专用上下文](<../../src/application/tasks/standalone-clean-intake-pump-context.ts>)、[三实体预留与结算](<../../src/application/tasks/standalone-clean-intake-pump-transition.ts>)和[执行器](<../../src/application/tasks/standalone-clean-intake-pump-executor.ts>)落实[首次取液规格](<../spec/standalone-clean-intake-pump.md>)，首次 Aspirate 完整成功后进入 Settle，保存原截止时间。

## 上下文与发布

上下文限定独立父进度、当前合法循环和空期限，调用[共用准备](<clean-intake-preparation.md>)检查空针筒、实际废液位、针筒就绪、阀输出和精确可用库存。脉冲、速度和等待时长使用 standalone_clean 配置。

预留捕获清洗液来源、批次、标定和库存版本，保存单层在途，针筒状态与内容退为未知候选，库存增加本次占用。成功后从原基值及完整 PMOVE 终态恢复内容，精确扣库存并释放本次占用，保留其他占用。来源切换清空跳过依据，原完整动作记录保持原值。

原静态工厂、私存匹配和执行核心承担事实顺序、身份核对及刷盘发布。结算使用实际 now_ms 加独立等待时长保存 deadline_at，重放按日志时间还原相同期限。UNKNOWN 或同步失败保留预留及占用，恢复后中断并保留来源未知影响。

## 验证入口

[独立取液测试](<../../tests/application/standalone-clean-intake-pump.test.ts>)通过[运行夹具](<../../tests/fixtures/standalone-clean-intake-pump.ts>)使用 40000 脉冲、速度 1300 和 73 ms 等待。独立模拟 Pico Worker 从检查、定位及切阀进入取液，确认 1 ml 清洗液、精确库存及原期限，并完整重放。

其他关键路径覆盖正负资源方向、已有分数占用、准备失败、私存内容及期限篡改、刷盘前旧实体可见且零发送、同步失败恢复和 UNKNOWN 保留预留。

关键验证在第 3 轮通过：独立取液 7 项，原清洗取液派发 23 项、三实体提交 12 项、独立清洗阀 9 项回归均已通过，合计 51 项。第 3 轮只修正切阀后节点下标的测试期望，生产代码沿用第 2 轮通过的类型检查、构建和 129 份 Schema 生成。lint 为 0 条错误、130 条复杂度警告，与本轮基线相同。独立静态审查未发现确定缺陷或主要覆盖缺口。

[原期限等待](<standalone-clean-wait.md>)与[首次排液阀](<standalone-clean-dispense-valve.md>)已承接 Settle，成功进入 ParallelDispense。[首次双泵](<standalone-clean-parallel-pump.md>)已接通并进入 LiftAfter，[循环交接](<standalone-clean-cycle.md>)已接通，后续取液复核原清洗库存版本，并保存本次期限。[连续驱动](<standalone-clean-driver.md>)组织全部循环和末次抬针，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
