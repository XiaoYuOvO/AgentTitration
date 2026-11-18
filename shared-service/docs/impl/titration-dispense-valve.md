# 滴定目标排液阀实现

按[目标排液阀规格](<../spec/titration-dispense-valve.md>)承接Target/Valve，完整成功后发布Vision/Done。切阀保持零选量和零预算占用、固定视觉会话和项目资源、针筒内容和来源库存，空窗口由后续视觉绑定及就绪流程接续。

## 代码入口

- [排液阀上下文](<../../src/application/actions/titration-dispense-valve-context.ts>)消费原目标执行上下文，限定Valve，复核固定预算及视觉初值、完整内容和依赖、XYZ目标坐标和停止、VALVE能力及固定取排输出配置。
- [预留和结算](<../../src/application/tasks/titration-dispense-valve-transition.ts>)复用原ValveUnit及任务/设备两实体替换。预留保存父子在途，成功候选转Vision/Done并增加父节点位置；完整事实结算后清空在途，刷新完整intake依赖，dose_epoch和active_segment仍为空。
- [执行器](<../../src/application/tasks/titration-dispense-valve-executor.ts>)浅继承ValveExecutor。[独立范围](<../../src/application/tasks/valve-executor-scope.ts>)核对Target、当前任务版本、动作/传输节点及vision_session_id；[完整静态工厂](<../../src/application/tasks/valve-reservation.ts>)仅增加滴定Target排液类，Source继续为取液阀。

## 持久化与诊断

沿用[阀影响提交](<valve-effect-commit.md>)的valve_before基值、Reserve/Settle和原因果事实链。私存及完整重放由同一阀工厂重建全部候选，并核对原输出、稳定时长、版本及持久化事实。日志可按任务/动作/单元/操作/提交关联切阀准备、发送和结算。同步前零发送，UNKNOWN及结算不持久保留已发布的预留和原内容库存；正式恢复中断任务并拒绝旧候选。

## 验证入口

[纯候选测试](<../../tests/application/titration-dispense-valve.test.ts>)和[Worker测试](<../../tests/application/titration-dispense-valve-executor.test.ts>)使用[真实目标定位夹具](<../../tests/fixtures/titration-dispense-valve.ts>)。两条入口为直接可信余液、真实完整取液后返回目标；切阀后核对Vision/Done、零选量预算、空视觉字段、完整资源和内容库存原值，整链重放与幂等回执。主要故障覆盖实时门禁、错误事实、同步门与同步失败、错误身份/范围、合法结构/哈希篡改、UNKNOWN和正式恢复拒绝。

4个文件共36项通过：新增纯候选7项、Worker13项，滴定目标定位Worker8项及原滴加排液阀Worker8项。新增测试在第二轮通过，定向回归在首轮通过；类型检查、构建和165份契约生成通过，lint为0错误、180条既有复杂度警告。独立只读审查核对机械前提、固定视觉及预算初值、完整事实结算和私存/重放重算，未发现确定Required或关键漏项。

当前机械准备已完成至Vision/Done，由[视觉会话核心](<titration-vision-session.md>)承接固定项目交付和进程内就绪。绑定事实及加液窗口持久化继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
