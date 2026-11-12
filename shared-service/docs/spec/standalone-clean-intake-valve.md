# 独立清洗取液阀

## 范围与前提

[独立清洗定位](<standalone-clean-position-executor.md>)完成下针或[循环交接](<standalone-clean-cycle.md>)后，当前循环处于 IntakeValve。本入口使用固定 standalone_clean 的 intake_us 和 valve_settle_ms，通过原阀两实体流程切换输出，成功进入 Aspirate。[独立取液泵](<standalone-clean-intake-pump.md>)承接各次合法循环并保存本次 Settle 原期限。父完成与服务受理由后续增量接入。

StandaloneCleanIntakeValveContext 复用 StandaloneCleanContext，核对独立父身份及固定配置。当前阶段须为 IntakeValve、循环下标有效、deadline_at 为空，任务运行且无暂停、取消或在途。

针筒内容须已知且精确为空。首次来源依赖为空，后续只捕获固定清洗液来源，完整依赖须等于 intakeDependencyVersions(device, 当前来源依赖)。设备须同步、空闲、运动许可和阀能力有效，无未决影响，阀版本已知。XYZ 均有有效参考、已知位置及确认停止依据，并处于独立策略废液位及下针深度。

## 预留与成功结算

StandaloneCleanIntakeValveReservation 捕获专用上下文，复用 createValveUnit、reserveValveDevice 和 settleValveDevice。单元采用独立父节点，成功后进度保存 Aspirate、增加的节点下标和空在途标记。预留保持 IntakeValve，仅设置单层 pending_unit_id 和 inflight_unit；阀输出及液路退为未知候选。

完整成功只接受对应命令的 OK、F、OUTPUT 原终态。输出、递增版本和稳定时长沿用原核对，结算从运动前液路基值恢复内容和来源，清除在途并从投影设备刷新完整依赖。循环次数、下标、预算、库存、空针筒及位置资源保持原值。

## 工厂与派发

静态阀工厂为 ActionType.Clean 装配具体类，选择独立预留对象。ValveAction 增加 Clean，StandaloneCleanIntakeValveExecutor 通过具体范围浅继承 ValveExecutor，限定独立父 IntakeValve，核对任务版本、动作和节点身份。专用上下文错误映射为 invalid_state 拒绝。

私存从当前实体重算预留，再从原 valve_before 及已刷盘事实重算成功结算。原单元、两实体日志 Schema、事实关联与重放格式保持原值。预留刷盘后才允许派发 VALVE，原登记和终态保存后提交结算。

UNKNOWN、失配结果和结算同步失败保留原阀预留。正式恢复沿用中断任务、保留在途及未知影响的规则。正式服务能力保持当前已装配范围。

## 实现与验证

专用上下文位于 application/actions/standalone-clean-intake-valve-context.ts，预留位于 application/tasks/standalone-clean-intake-valve-transition.ts，执行器位于 standalone-clean-intake-valve-executor.ts。原工厂和执行范围提供固定装配。

关键测试覆盖以下路径：

- 独立配置、单层在途、完整成功及内容、库存和循环字段保留。
- 实际 AT1 与独立模拟 Pico 从检查、定位到切阀和 Aspirate，并完整重放。
- 错误位置、停止依据、空针筒或依赖失配时拒绝准备。
- 私存拒绝下一阶段或参数篡改，预留刷盘前零发送，同步失败和 UNKNOWN 保留预留。

运行类型检查、构建及 Schema 生成、lint，回归原清洗阀和阀两实体提交。关键验证从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
