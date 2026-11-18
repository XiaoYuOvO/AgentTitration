# 滴定补取请求与纯准备

## 范围与目标

承接[有限段](<titration-segment.md>)的refill_required，按[自动补取](<../../../docs/spec/vision-collaboration.md#自动补取与披露>)为当前不足余液准备来源传输。补取保留视觉会话、修订、目标管预算和已有确认量，在容量、库存和行程内尽量取满。本轮提供受控请求上下文与冻结纯候选，[专用请求登记与私存](<titration-refill-commit.md>)承接纯候选，真实补取派发及返回目标窗口按依赖接入。待用户决策事项：无。

## 共用请求边界

TitrationSegmentRequestInput为原TitrationSegmentInput去掉execution_identity。TitrationSegmentRequestContext只验证严格规范request、当前私存窗口视图与回执、任务/设备、动作/修订/项目/来源范围、完整依赖、当前预算与整数纳升量化；返回冻结输入、固定定义、父状态、预算位置、请求脉冲、可信液路以及可空的扣减后余量。它允许已用为正，窗口仍须当前开放且逐值匹配，剩余预算能覆盖整个请求，原请求不得超过容量。

原TitrationSegmentContext先校验执行身份，再复用该请求上下文；余量不足仍抛RefillRequired，足够时使用原普通排液机械命令检查，返回原不透明段所需字段。原段构造、预留和成功计量行为保持，不为不足余液请求构造device unit。

## 共用取液条件

首次来源上下文的设备、针筒、来源、库存、来源位置及时间检查提取为本组件可复用的具名函数，保留原首次状态和少于1脉冲余液限制。补取复用相同实时选量检查，但允许同来源同批的正数余液包含多个完整脉冲。

当前设备须Synced、Idle、armed已知true、无未决影响；针筒能力/配置、版本、参考、停止、位置和液路有效，当前XYZ仍在原目标并停止，阀路保持目标排液配置。来源为固定动作唯一active网格，同批库存已知、无未决影响且结构/实体匹配；时间有效且不回退。来源目标由原位置解析器校验。

选择量复用selectIntakeSteps和wholeStepsIn，以完整针筒容量作remaining_steps，受当前可信余液、可用库存、普通最大单段、剩余取液行程和AT1范围共同限制。保留分数余液，不能以目标管剩余预算限制取液。选量须正，补取后名义余量须能够覆盖当前请求的量化名义量；库存或行程不足时返回PreconditionFailed，后续驱动转普通暂停。

## 补取候选

prepareTitrationRefill(input,transfer_node_id)输入为共用请求输入及inventories；节点UUID与原父/传输节点不同。只有原请求扣减余量为null才能准备补取；其余合法请求返回InvalidState，超预算/容量/陈旧窗口及原请求校验错误沿用原有限段错误。新增补取错误复用TitrationIntakeErrorCode，不增加领域类别。

返回operation=TitrationRefillOperation.Prepare、segment_accepted=false、完整request和原binding/window_commit_id、设备与库存身份/预期存储版本、now_ms以及单任务changes。候选关闭dose_epoch，父stage=Refill、refill_stage=Lift，refill_request保存request_id/logical_operation_id/原dose_epoch及Refilling阶段。来源传输为Aspirate/Source/Lift，保留来源/批次/固定标定与新节点、选定脉冲及零confirmed。当前依赖捕获来源库存，父node_index和任务version/task_version/progress_seq各增1，updated_at使用本次有效时间。

预算、已用/预留、action/vision_session/plan_revision、固定项目、设备、库存和输入保持。候选不创建在途单元，原不足余液请求只代表待登记的补取处理，后续不会作为旧速度段自动发送。纯候选不构成私存消费或连接授权。

## 实现与验证

实现位于application/tasks/titration-refill-preparation.ts，有限段请求上下文与首次取液共享校验在原组件文件内维护。测试只覆盖关键路径：真实Worker完成100nl后发布后续窗口，当前400.5nl、预算剩475nl收到450nl请求，准备精确取满、保留已用4步和分数余液；普通容量/库存/行程约束、足量不补取、超预算/旧窗口和机械/库存不足拒绝、冻结与原输入隔离。执行身份及原有限段、首次取液行为作回归。

统一执行npm run typecheck、npm run generate（含build）、npm run lint；Vitest按文件node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。最多3轮关键验证，命令由主Agent统一运行；若并行，主Agent加子Agent最多3个活跃。方案与代码分开提交，保留用户文件和旧运行数据。M1-G2完整验收后立即暂停人工审查。
