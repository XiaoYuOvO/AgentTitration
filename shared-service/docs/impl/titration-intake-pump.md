# 滴定来源取液泵实现

按[来源取液规格](<../spec/titration-intake-pump.md>)接通Aspirate/Pump至Aspirate/LiftAfter。三实体预留和完整PMOVE结算只占用、扣减新取体积，针筒内容另外保留原分数余液；固定视觉会话、项目资源和目标预算保持原值。

## 代码入口

- [来源上下文](<../../src/application/actions/titration-source-context.ts>)通过createAspirate捕获当前Aspirate，原create保持Source范围。两个入口共用原固定初值、预算、资源和来源校验。
- [泵上下文](<../../src/application/tasks/titration-intake-pump-context.ts>)使用[共用网格取液支持](<../../src/application/tasks/source-intake-pump-support.ts>)复核来源坐标、针筒与取液阀、库存及精确量。amount是新取体积，contents_after是原余液加新取体积，分别深冻结。
- [三实体预留及结算](<../../src/application/tasks/titration-intake-pump-transition.ts>)复用原SyringePumpUnit、位置和内容未知候选、库存占用及完整事实投影。成功保存来源、标定及ActionType.Titrate同来源依据，刷新结算后的库存依赖。
- [执行器](<../../src/application/tasks/titration-intake-pump-executor.ts>)浅继承原IntakePumpExecutor。[独立范围](<../../src/application/tasks/intake-pump-executor-scope.ts>)核对版本、Aspirate、动作/传输节点及vision_session_id；[静态工厂](<../../src/application/tasks/intake-pump-reservation.ts>)仅装配滴定Aspirate，其余保持未支持。

## 持久化与恢复

沿用[三实体影响提交](<intake-pump-effect-commit.md>)的intake_before基值、Reserve/Settle及因果事实关联，私存和重放从同一工厂逐值重算全部替换。日志可按task/action/unit/operation/commit查询发送、观测与结算。预留同步前保持旧实体且零发送；UNKNOWN或结算不持久保留已发布预留、原内容候选和来源占用。正式恢复保存未决来源影响并中断任务，旧成功结算拒绝。

## 验证入口

[纯候选测试](<../../tests/application/titration-intake-pump.test.ts>)及[Worker测试](<../../tests/application/titration-intake-pump-executor.test.ts>)使用[取液夹具](<../../tests/fixtures/titration-intake-pump.ts>)，从真实Inspect、PrepareIntake、来源定位和切阀开始。关键路径覆盖空内容/半纳升余液的200000/199999选量、精确内容和库存、原占用、双方向、固定预算与会话资源、完整重放、幂等回执、同步故障、合法结构/哈希篡改、UNKNOWN及恢复后旧结算拒绝。

两轮内4个文件共34项通过：新纯候选9项、Worker9项，滴定来源阀Worker8项及原滴加取液Worker8项。类型检查、构建和163份契约生成通过；lint为0错误、174条警告，本轮没有新增复杂度警告。首轮仅2个纯测试误要求名义体积约分，第二轮改为分子交叉相乘核对精确值后9项全过，生产代码未改变；已通过且未修改的Worker和生成结果沿用首轮。独立只读审查核对受控来源捕获、完整事实及私存重放，未发现确定Required或关键漏项。

本入口完成至Aspirate/LiftAfter，由[取液后安全抬针](<titration-intake-lift.md>)承接至Aspirate/Done。目标传输及视觉窗口继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
