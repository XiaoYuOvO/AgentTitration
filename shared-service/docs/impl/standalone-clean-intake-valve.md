# 独立清洗首次取液阀

[专用上下文](<../../src/application/actions/standalone-clean-intake-valve-context.ts>)、[阀预留](<../../src/application/tasks/standalone-clean-intake-valve-transition.ts>)和[发送执行器](<../../src/application/tasks/standalone-clean-intake-valve-executor.ts>)按[首次取液阀规格](<../spec/standalone-clean-intake-valve.md>)装配原阀核心，成功后将独立父进度推进到 Aspirate。

## 上下文、预留与派发

StandaloneCleanIntakeValveContext 复核当前合法循环、空针筒、完整设备依赖和实际废液位，使用 standalone_clean 输出及稳定时长。首次来源依赖为空；后续通过[循环交接](<standalone-clean-cycle.md>)保留唯一固定清洗液来源。XYZ 参考、位置和停止依据沿用共用阀门禁。

单元使用独立父节点，预留只设置单层 pending_unit_id，并将阀输出和液路退为未知候选。完整成功从原液路基值结算，清除在途，刷新全部初始清洗依赖。针筒内容、位置资源、循环次数、预算和库存保持原值。

[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)为 Clean 选择专用构造器，私存匹配和重放复用原工厂与事实关联。专用发送范围核对任务版本、动作和独立节点，原执行核心在预留刷盘后派发，在登记及终态保存后结算。

## 验证入口

[独立清洗取液阀测试](<../../tests/application/standalone-clean-intake-valve.test.ts>)使用区别于前、后置清洗的 850 μs 输出和 37 ms 稳定时长。纯候选覆盖单层预留、完整成功和前提失配。独立模拟 Pico Worker 从检查、定位到实际切阀，核对 Aspirate 和完整重放。

关键故障覆盖私存拒绝两阶段下一进度篡改、旧版本与节点拒绝、预留刷盘前零发送、同步失败及 UNKNOWN 保留原预留。输出、版本及稳定时长失配由共用成功投影拒绝。

第 1 轮通过 4 个文件、46 项测试：独立取液阀 9 项、原清洗阀派发 8 项、阀提交 20 项及独立定位派发 9 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、130 条复杂度警告，与本增量基线相同。独立静态审查未发现确定实现缺陷或主要调用路径关键覆盖缺口。

[独立取液泵](<standalone-clean-intake-pump.md>)已承接 Aspirate 并保存 Settle 原期限；[原期限等待](<standalone-clean-wait.md>)承接 Settle 到期推进。[连续驱动](<standalone-clean-driver.md>)已组织后续液路循环，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
