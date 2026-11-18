# 滴定目标定位实现

按[目标定位规格](<../spec/titration-target-position.md>)承接Target/Lift，通过原三阶段定位及新鲜查询进入Target/Valve。定位保留零选量、零预算预留、固定会话与项目资源、针筒内容和来源库存。

## 代码入口

- [目标执行上下文](<../../src/application/actions/titration-target-context.ts>)捕获未完成Target、固定目标及Dispense传输，复核固定父初值、预算及项目资源。内容至少有一个完整标定脉冲，来源批次、容量和完整intake依赖有效；空来源捕获和完整取液的唯一库存捕获均可使用。
- [定位决策](<../../src/application/actions/titration-target-position.ts>)浅继承目标执行上下文，限定Lift/Move/Lower，复用原目标解析和nextTransferPosition，增加父节点位置并刷新完整依赖。
- [预留、结算与零推进](<../../src/application/tasks/titration-target-position-transition.ts>)复用PositionUnit、两实体替换及单任务position_advance，父子在途同步保存和清除，完整事实投影后保持液路和内容。
- [查询上下文](<../../src/application/tasks/titration-target-position-query.ts>)复用Z和Platform选择器，PrepareTarget锚点可作为首次查询依据。[运动及查询执行器](<../../src/application/tasks/titration-target-position-executor.ts>)浅继承原核心，独立范围核对版本、Target、动作/传输节点和vision_session_id。

## 持久化与诊断

完整TitrationStage定位表仅新增Target工厂，Source和Aspirate保持原行为。原私存及重放通过同一工厂重建预留、完整成功结算、零推进和查询候选；任务/动作/单元/操作与提交身份继续关联日志。同步前零发送，UNKNOWN或同步失败保持已发布预留、内容和库存并阻塞继续发送。

## 验证入口

[纯候选测试](<../../tests/application/titration-target-position.test.ts>)和[Worker测试](<../../tests/application/titration-target-position-executor.test.ts>)使用[目标定位夹具](<../../tests/fixtures/titration-target-position.ts>)。验证直接可信余液及真实完整取液双入口，保持零选量/预算、固定会话资源和物理原值；包含三阶段定位、新鲜查询锚点、零推进、零步运动、同步故障、合法结构/哈希篡改拒绝及UNKNOWN保留预留。

首轮4个文件共34项通过：新纯候选7项、Worker8项，滴定目标准备持久化10项及原滴加目标定位Worker9项。类型检查、构建和165份契约生成通过；lint为0错误、180条警告，新增目标状态捕获和实时前提的复杂度均为17，低于硬上限20。独立只读审查核对零选量、固定预算与视觉初值、完整内容、PrepareTarget查询锚点及私存/重放重算，未发现确定Required或关键漏项。

当前定位入口完成至Target/Valve，由[目标排液阀](<titration-dispense-valve.md>)承接至Vision/Done。视觉绑定及加液窗口继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
