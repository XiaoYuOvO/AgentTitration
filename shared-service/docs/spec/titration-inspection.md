# 滴定初始进度与首次检查

## 目标与范围

按[滴定行为](<action-behavior.md#滴定>)及[视觉协作](<../../../docs/spec/vision-collaboration.md>)建立首次机械阶段候选。复用已有TitrationProgress、固定受理资源及精确预算，不增加视觉消息或设备发送旁路。本入口只计算候选；[检查提交](<titration-inspection-commit.md>)负责原子启动、持久化及重放，取排液、绑定及窗口由后续执行链接入。正式服务继续使用[8类装配](<../impl/service-start.md>)。

## 初始进度

initialTitrationProgress接收ValidatedTaskDefinition、ActionIdentity<ActionType.Titrate>及plan_revision。身份中的动作下标、action_id、父节点和vision_session_id须有效且与固定滴定动作对应。修订为规范正整数，预算为固定动作volume_ml对应的整数纳升。

返回未完成Inspect：node_index=0，pending_unit_id及全部设备/来源依赖为空；vision_session_id和plan_revision保留调用方给定值；budget_nl保存请求纳升，used_steps和reserved_steps为文本0。dose_epoch、active_segment、refill_request、final_review、endpoint、refill_stage、clean_progress、transfer_progress均为空。结果通过原闭合Schema并深复制冻结。初始进度不分配随机身份，不开放加液窗口，也不声称模型已加载。

## 受控上下文

application/actions/titration-inspection-context.ts提供私有构造的TitrationInspectionContext。create接收task/device，可复用ValidatedTaskDefinition；以current复核固定计划、快照及动作身份后深复制冻结。任务须为Running、无pause、cancel_intent、inflight_unit和finished_at。当前父进度必须逐值等于本次动作、父节点、视觉会话及任务plan_revision生成的初始进度。

当前动作预算须唯一，请求纳升、SYRINGE标定身份及版本一致，已用和预留为0；其他动作也无预留。首次检查不重置预算。

固定acceptance_resources必须存在，复用analyzeTaskAcceptanceResources及默认计划限制复核完整固定计划、项目版本、所属模型标签及来源批次浓度规则。缺少资源、失配项目或非法固定来源属于TitrationInspectionError.InvalidInput。项目内容哈希继续由原受理资源输入边界验证，本纯入口不承担新资源装载。上下文公开本动作唯一的固定project，不回退最新版本；项目与模型就绪仍由后续绑定负责。结构、固定身份、初值或资源语义无效时抛该有限错误。

## 机械选择

application/actions/titration-inspection.ts提供inspectTitration。先检查液路已知及无设备未决影响，否则返回ActionDecisionKind.Pause、DeviceUnknown、locked=true并保持原进度。可信针筒余量按精确比例核对固定容量；超容量或非空内容的来源/批次与固定滴定来源不符，返回PreconditionFailed、locked=false。

固定来源及目标位置已通过资源门禁；通过原位置解析器核对可定位性。有效空内容或同来源不足一个完整标定脉冲的分数余量进入Source，已有至少一个完整脉冲进入Target。来源取液后续尽量取满，不在此按目标预算选择补取量。

成功使用TitrationInspectionDecisionKind.Advance，node_index加1，捕获intakeDependencyVersions(device, [])，其余预算、会话及空子进度保持原值。结果深复制冻结。此候选只选择机械入口，不消费预算、不启动摄像头、不产生加液段或设备效果。

## 实现与验证

新增上述两份生产文件及tests/fixtures/titration-inspection.ts、tests/application/titration-inspection.test.ts。原类型、注册表及正式服务能力不变，无新增依赖。使用原生枚举与关联联合，按原专用上下文方式组织，不引入泛化执行框架。

关键测试覆盖初值/身份/会话/修订及引用隔离，完整固定项目解析，空余量/同来源完整脉冲/不足一脉冲选择，来源或批次失配、未知内容、设备未决影响、超容量暂停，以及预算/进度/项目资源/固定定义篡改拒绝。回归原滴加首次检查、资源门禁和精确额度。

主Agent统一执行：

```powershell
npm run typecheck
npm run generate
npm run lint
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/titration-inspection.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/dropwise-inspection.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/domain/task-acceptance-resources.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/domain/numeric.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

先单独提交本方案、M1映射和导航再编码。同功能从首轮计数，最多3轮；第3轮仍失败须暂停协商。保留用户文件和旧运行数据。M1-G2尚未完成；全部验收后暂停人工审查。当前未决用户决策：无。
