# 滴定来源取液阀实现

按[取液阀规格](<../spec/titration-intake-valve.md>)接通Source/Valve至Aspirate/Pump。切阀保留固定选量、视觉会话、项目资源、来源库存、针筒内容和目标预算；实际吸液及视觉窗口由后续入口承接。

## 代码入口

- [阀上下文](<../../src/application/actions/titration-intake-valve-context.ts>)消费原TitrationSourceContext，复核来源坐标、停止、完整取液依赖及独立阀配置。上下文冻结任务、设备和原生VALVE参数。
- [预留与结算](<../../src/application/tasks/titration-intake-valve-transition.ts>)复用原ValveUnit、两实体替换、valve_before及完整终态核对。预留保存两级在途，成功刷新依赖并进入Aspirate/Pump；阀变化与针筒内容分别处理。
- [执行器](<../../src/application/tasks/titration-intake-valve-executor.ts>)浅继承原ValveExecutor。[独立范围](<../../src/application/tasks/valve-executor-scope.ts>)核对任务版本、Source、动作身份、传输节点及vision_session_id；[静态工厂](<../../src/application/tasks/valve-reservation.ts>)仅装配滴定Source，其余阶段保持未支持。

## 持久化与诊断

复用原[阀影响提交](<valve-effect-commit.md>)。预留、意图、登记、原始观测和结算沿同一日志顺序持久化，可按task/action/unit/operation/commit关联。私存和重放由同一阀工厂从当前实体及原液路基值重算，预算与会话不作为新的设备影响。同步失败或不可信终态保留已发布实体；发送后的UNKNOWN保持两级预留并阻塞实例。

## 验证入口

[纯候选测试](<../../tests/application/titration-intake-valve.test.ts>)使用[取液阀夹具](<../../tests/fixtures/titration-intake-valve.ts>)核对空内容与半纳升余液、完整成功结算、实时前提和事实拒绝。[Worker测试](<../../tests/application/titration-intake-valve-executor.test.ts>)从真实Accepted、Inspect、PrepareIntake及来源三阶段定位开始，切阀后核对200000/199999选量、575nL零已用/预留预算、资源会话、内容库存和整链重放。另覆盖幂等回执、同步前零发送、同步失败、错误身份与其他动作范围、合法结构/哈希篡改拒绝及UNKNOWN预留。

首轮4个文件共32项通过：新纯候选7项、Worker8项，滴定来源定位Worker8项及原滴加阀Worker9项。类型检查、构建和163份契约生成通过；lint为0错误、174条警告，本轮生产增量没有新增复杂度警告。来源定位与原滴加阀Worker作为定向回归。独立只读审查核对来源前提、视觉身份、完整事实、私存与重放重算，未发现确定Required或关键漏项。

本入口完成至Aspirate/Pump，由[来源取液泵](<titration-intake-pump.md>)承接至LiftAfter。取液后抬针、目标传输及视觉窗口继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
