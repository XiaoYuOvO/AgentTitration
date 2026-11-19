# 滴定补取来源机械链

## 范围

承接[补取请求登记](<titration-refill-commit.md>)的Refill/Lift，复用来源定位、新鲜查询、取液阀、针筒取液和取液后抬针执行器，完成来源传输至Done。父stage始终为Refill，refill_request始终为Refilling；保留原请求处理记录、vision_session_id、累计used_steps、零reserved_steps和项目资源。[返回目标与机械就绪](<titration-refill-target.md>)承接来源Done；新窗口和正式滴定驱动由后续增量接入。用户待决事项：无。

首次来源、阀泵与抬针路径仍按各自规格执行，补取路径按本规格捕获动态累计预算和已有余液。共用执行器不重新解释原余液不足请求；历史segment_accepted=false保持。

## 受控捕获及机械进度

来源上下文增加Refill捕获：任务Running、无暂停/取消/完成/在途，父动作身份匹配；dose_epoch、active_segment、final_review、endpoint和clean_progress为空。固定初值检查保留预算上限、修订、会话及项目资源；允许used_steps为当前任务预算的累计量，所有预算无预留，累计量未超预算。refill_request为Refilling，父refill_stage与传输阶段对应。

| 来源传输阶段 | refill_stage | 处理器 |
|---|---|---|
| Lift | Lift | 原来源定位 |
| Move | Source | 原来源定位 |
| Lower | LowerSource | 原来源定位 |
| Valve | IntakeValve | 原取液阀 |
| Pump | Aspirate | 原取液泵 |
| LiftAfter | LiftAfter | 原取液后抬针 |
| Done | LiftAfter | 来源传输完成，等待返回目标准备 |

来源位置、批次、标定、库存捕获和selected_steps范围沿原校验；取液前confirmed_steps=0，抬针时confirmed_steps=selected_steps。每次成功决策增加node_index并更新refill_stage；预留保持当前阶段与两级在途，结算清空在途并刷新原依赖。源阶段静态完整表负责定位与抬针分派，尚未接入的Refill阶段保持未支持。

## 余液、库存和物理依据

补取前允许已知、同来源同批次的完整脉冲余液及分数余液。余液加selected_steps的固定标定体积须在针筒容量内。首次取液继续要求余液不足一个完整脉冲。

取液阀和泵沿原来源深度、XYZ/针筒参考与停止、通信许可、阀版本及实时依赖检查。库存可用量、来源和版本须匹配当前实体。三实体预留仅占用新增量；完整成功后仅扣除新增量，释放本次占用，针筒内容为原余液加新增量。目标预算保持。

补取后抬针要求已知内容同来源同批次、总量在容量内、减去新增量非负；差额可含完整脉冲余液。首次取液仍要求差额不足一步。余液的具体原值由原取液三实体预留与成功事实重算保证。

## 持久化、发送及故障

补取准备加入原定位查询锚点，保留原commit/operation/receipt。定位、阀和泵的工厂及独立scope接受对应补取阶段，继续核对任务版本、动作、传输节点和视觉会话。私存与重放通过同一工厂从真实当前实体重算；沿原记录格式，无新增公共Schema。

原预留刷盘、发送意图、登记、终态事实和结算顺序保持。预留sync前零发送，完整取液成功前库存remaining保持；UNKNOWN或结算sync失败保留已发布预留、未知内容和库存占用并阻塞。正式恢复保留补取历史及累计预算，旧运动结算继续拒绝。

## 关键验证

新增真实Worker补取来源测试，先完成真实100nL有限段，再从不足450nL的801/2nL内容登记补取。核对199904步新增取液、9996001/2nL最终内容、库存只扣4997600nL、累计4步用量和原请求处理结果保持，并完成整链重放。补测错误阶段/请求相位/累计预算、预留sync前零发送、UNKNOWN及恢复保留。复用原首次来源和阀泵抬针测试作回归。

执行npm run typecheck、npm run generate（含build）、npm run lint；Vitest按文件使用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <file> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。关键验证从首次执行计数，最多3轮。方案先独立提交，再编码；保留用户文件与旧数据。M1-G2全部验收后暂停人工审查。
