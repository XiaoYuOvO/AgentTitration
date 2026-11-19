# 滴定补取返回目标与机械就绪

## 范围

承接[补取来源机械链](<titration-refill-source.md>)的Refill/LiftAfter、来源传输Done，复用目标准备、目标定位/新鲜查询和排液阀，返回固定目标并保存Refill/Done、refill_request.Ready。父stage始终Refill，dose_epoch为空，原不足余液请求继续为segment_accepted=false；本轮不发布新窗口或派发加液泵。新窗口以返回机械结算为依据单独接入。用户待决事项：无。

首次目标准备、目标定位及排液阀保持各自初始零已用规则，补取复用路径遵守本规格的累计预算和请求前提。

## 受控状态与目标准备

从来源和返回目标捕获共用补取固定状态校验：Running、当前动作身份、固定修订/视觉会话/预算上限与项目资源，父用量等于当前任务预算用量、全任务零预留、累计标定量未超预算；dose_epoch、active_segment、final_review、endpoint、clean_progress及两级在途为空，refill_request为Refilling。来源阶段继续检查原refill_stage映射。

目标准备的Refill入口复用TitrationIntakeLiftContext.createDone，要求完整确认量、已知同来源同批次内容、内容减去新增量非负、总量在容量内、设备/来源依赖一致和Z=0已停止。现有针筒能力、参考、停止、版本、普通行程与固定目标解析继续适用。

prepareTitrationTarget及PrepareTarget生命周期提交支持第三个Refill入口。成功保持父Refill、累计用量、原补取请求，refill_stage进入Target；创建新传输节点Dispense/Target/Lift，selected_steps=confirmed_steps=0，仅推进任务版本、task_version、progress_seq、node_index及更新时间。新节点区别于父与旧来源节点。设备、内容、库存和目标预算保持原值。原私存匹配器、准备查询锚点及重放从当前实体重建整份提交，沿原Schema。

## 返回定位与排液阀

| 目标传输阶段 | refill_stage | 处理器 |
|---|---|---|
| Lift | Target | 原目标定位 |
| Move | Target | 原目标定位 |
| Lower | LowerTarget | 原目标定位 |
| Valve | DispenseValve | 原目标排液阀 |
| Done | Done | 机械就绪，等待新窗口 |

目标上下文接受首次Target或Refill的对应目标阶段，补取要求非空且唯一的原来源/库存捕获与固定身份版本。传输仍为零选量、零确认量，复核固定目标、可信同来源同批内容、容量、实时依赖与针筒普通状态。定位决策同步推进refill_stage，零位移推进与新鲜查询沿原事实和锚点。

排液阀在目标深度使用固定dispense_us。成功候选保持Refill、进入RefillStage.Done及TransferStage.Done，将原refill_request.phase置Ready，其request_id、logical_operation_id和旧dose_epoch保持。剂量窗口仍为空，历史处理记录保持原值。完整成功前仅保存当前Refilling及预留，UNKNOWN或同步失败沿原公共故障规则阻塞并保留原预留。

定位和阀工厂按完整RefillStage表装配，独立scope继续核对任务版本、动作、传输节点和视觉会话；来源执行器拒绝目标阶段，取液执行器拒绝排液阀阶段。私存/重放从当前实体或原冻结基值通过同一工厂逐值重算。

## 关键验证与交付

一个真实Worker先完成100nL有限段、450nL不足余液补取、199904步新增取液和安全抬针，再准备返回目标并完成定位、新鲜查询和排液阀。核对全程累计used4/reserved0、固定会话与项目资源、库存/内容/原请求历史保持，最终Refill/Done/Ready、空窗口；旧请求不能受理为加液段。完整重放及合法结构/hash篡改预算或请求状态拒绝。复用真实阶段实体验证提前准备、错误补取相位/阶段或目标拒绝；目标准备sync前旧值可见、零发送。

原首次目标准备/提交、目标定位、排液阀和补取来源测试作为回归。执行npm run typecheck、npm run generate（含build）、npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。同功能最多3轮关键验证；方案先独立提交后编码，验证通过后提交实现。保留用户文件与旧运行数据，M1-G2完整验收后暂停人工审查。
