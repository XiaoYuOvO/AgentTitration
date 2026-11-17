# 滴定来源定位实现

[来源上下文](<../../src/application/actions/titration-source-context.ts>)与[定位决策](<../../src/application/actions/titration-source-position.ts>)按[来源定位规格](<../spec/titration-source-position.md>)承接首个来源传输，复用原安全抬针、来源平移及下针核心。固定项目、视觉会话和零预算占用经原检查上下文复核，来源库存依赖与选量全程保留。

## 候选与端口链

[两实体预留及纯推进](<../../src/application/tasks/titration-source-position-transition.ts>)复用原PositionUnit和成功投影；预留保存父与子两级在途，成功后刷新完整取液依赖。[新鲜查询](<../../src/application/tasks/titration-source-position-query.ts>)复用原Z及Platform选择器，初始PrepareIntake和后续位置发布均可作为锚点。

[执行器](<../../src/application/tasks/titration-source-position-executor.ts>)只持有原PositionExecutor/QueryExecutor及独立滴定来源范围。请求除原版本、动作及传输节点外还匹配vision_session_id；工厂的完整TitrationStage表只装配Source。其他滴定阶段和其他动作范围保持原规则。

## 私存与观测

私存与完整重放仍由同一定位工厂重算。原日志可沿task/action/unit/operation及锚点commit关联准备、STATE查询、运动预留与结算；预算和会话不参与新的设备影响。原同步前零发送及UNKNOWN保留预留规则继续有效。

## 验证入口

[纯候选测试](<../../tests/application/titration-source-position.test.ts>)及[Worker测试](<../../tests/application/titration-source-position-executor.test.ts>)使用[独立模拟会话](<../../tests/fixtures/titration-source-position-runtime.ts>)，从真实Inspect与PrepareIntake提交开始。Z=0时纯推进，Z非零且版本缺失时先由PrepareIntake锚点查询，再完成抬针、平移与下针；完整保留200000/199999选量、预算、资源包、库存及液路并重放。主要验证还包括同步前零发送、同步失败、会话/节点/版本范围、合法哈希篡改拒绝和UNKNOWN两级预留。

第三轮4个文件共31项通过：新纯候选7项、Worker8项，原滴加来源Worker9项及滴定来源准备持久化7项。类型检查、构建和163份契约生成通过；lint为0错误、174条警告，新增来源门禁复杂度17/11/15，均在硬上限20内。前两轮停在新增测试类型检查，主Agent补齐Titrate收窄及ActionType导入后通过，生产代码保持原值。只读审查未发现确定Required或主路径漏项。

本入口完成至Source/Valve，由[来源取液阀](<titration-intake-valve.md>)承接至Aspirate/Pump。实际吸液、后续目标定位及视觉协作继续接入；正式服务仍为[8类装配](<service-start.md>)，M1-G2尚未完成。
