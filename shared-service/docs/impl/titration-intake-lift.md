# 滴定取液后安全抬针实现

按[安全抬针规格](<../spec/titration-intake-lift.md>)承接完整来源取液，将Z抬至0并进入Aspirate/Done。选量与确认量、结算后库存版本、针筒内容及液路、目标预算、固定会话和项目资源保持原值。

## 代码入口

- [来源上下文](<../../src/application/actions/titration-source-context.ts>)通过createIntakeLift限定Aspirate与confirmed_steps=selected_steps，原Source和泵捕获继续要求确认量0。固定父初值、预算和资源校验共用原入口。
- [抬针上下文](<../../src/application/actions/titration-intake-lift.ts>)浅继承来源上下文，分别捕获LiftAfter或Done。内容减去确认量名义体积后只允许不足一个完整脉冲的余液，精确数值支持等价有理数；未知状态和已知失配沿原暂停码处理。
- [两实体预留及结算](<../../src/application/tasks/titration-intake-lift-transition.ts>)使用原PositionUnit和完整MZ事实。预留保存两级在途及未知Z候选，成功清空在途、刷新完整取液依赖并保留液路和库存。
- [零位移推进](<../../src/application/tasks/titration-intake-lift-advance.ts>)复用原position_advance；[执行器](<../../src/application/tasks/titration-intake-lift-executor.ts>)浅继承PositionExecutor。独立范围核对Aspirate/LiftAfter、任务版本、动作/传输节点及vision_session_id，query保持未支持。

## 持久化与诊断

私存和完整重放使用原[定位影响提交](<position-effect-commit.md>)与[单任务零位移推进](<water-position-advance.md>)，经同一静态工厂重算当前实体和完整候选。预留、意图、登记、观测和结算沿原因果顺序保存，可按task/action/unit/operation/commit关联。同步前零发送；UNKNOWN或结算同步失败保留已发布的两级预留及已确认内容，正式恢复中断任务并拒绝旧结算。

## 验证入口

[纯候选测试](<../../tests/application/titration-intake-lift.test.ts>)和[Worker测试](<../../tests/application/titration-intake-lift-executor.test.ts>)使用[真实取液夹具](<../../tests/fixtures/titration-intake-lift.ts>)，覆盖200000/199999完整确认及5000000nL或9999951/2nL内容、575nL零已用/预留预算和原资源会话、库存液路、等价分数、零位移推进与MZ0。Worker从真实检查、准备、定位、阀和泵后完成抬针，核对完整重放、幂等回执、同步前零发送、错误范围/身份、合法结构/哈希篡改拒绝、同步故障、UNKNOWN及恢复后旧结算拒绝。

首轮4个文件共32项通过：新纯候选7项、Worker8项，滴定取液泵Worker9项及原滴加抬针Worker8项。类型检查、构建和163份契约生成通过；lint为0错误、176条警告。新增抬针前提与独立scope的复杂度分别13/11，原来源校验由11增至12，均低于硬上限20。独立只读审查核对确认量捕获、精确内容、完整MZ事实及私存/重放重算，未发现确定Required或关键漏项。

本入口完成至Aspirate/Done，由[首次目标准备](<titration-target-preparation.md>)承接为零选量、零预算预留的Target/Lift。目标定位及视觉窗口继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
