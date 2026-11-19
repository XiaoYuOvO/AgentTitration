# 添加首次目标管定位

## 范围

[首次目标批次准备](<add-target-preparation.md>)成功后，添加处于 Target/lift。本功能接通 lift、move 和 lower，成功后进入 Target/valve。[目标排液阀](<add-dispense-valve.md>)及[目标排液泵](<add-dispense-pump.md>)承接实际排液。[连续排液驱动](<add-dispense-driver.md>)串联定位、排液及抬针。

定位、零位移及查询复用原执行核心。目标定位保持本批药品内容、库存及预算占用。正式服务准入由原装配决定。

## 固定上下文

[共用目标上下文](<add-dispense-valve.md#共用目标上下文>)捕获固定定义、当前任务及设备的冻结副本。任务须运行中，暂停、取消、在途及两级 pending_unit_id 为空。当前动作和进度须为未完成添加，父阶段为 Target，清洗子进度为空。动作身份和下标须匹配当前任务。AddTargetPositionContext 浅继承共用上下文，核对定位阶段并提供原定位决策。

批次下标和累计已送量遵守[多批次规则](<add-multiple-batches.md#累计量与批次约束>)。传输方向为 Dispense，阶段为 Lift、Move 或 Lower。位置须匹配固定动作的 target_tube。正整数 selected_steps 等于 batch_steps，且不超过剩余量。confirmed_steps 为 0。

药品来源按固定动作网格坐标唯一解析为活跃 Grid 容器。传输来源、批次及标定须匹配固定快照。父依赖恰好捕获该来源及库存身份和版本。总脉冲须匹配原请求量化，唯一预算须匹配请求纳升与固定标定。used_steps 等于累计已送量，reserved_steps 等于本批脉冲。

## 当前前提与决策

液路、针筒位置或停止依据未知，或设备存在未决影响时，返回锁定的 device_unknown。针筒版本、阀版本、参考或能力缺失时，先返回 device_not_ready。已知未停止、完整依赖失配、内容来源或体积不符时，返回 precondition_failed。

针筒内容来源及批次须匹配传输，精确体积须等于本批名义体积。等价分数通过精确有理数比较。完整依赖使用 intakeDependencyVersions，保留结算后的药品库存依据。库存不参与定位替换或重新选量。

目标请求使用固定 target_tube，通过原位置解析器取得布局深度。nextTransferPosition 负责通信、许可、运动模式、XYZ 参考和能力，以及行程和命令参数。

nextAddTargetPosition 返回命令、零位移推进或暂停。成功候选增加父 node_index，子阶段按 lift、move、lower、valve 顺序推进。父阶段始终保持 Target。预算、选量、确认量和药品内容保持原值。候选通过 AddProgressSchema 后冻结。

## 预留、查询和发送

AddTargetPositionReservation 复用原定位单元及两实体构造函数。单元绑定目标传输节点，预留设置父子在途及 inflight_unit。参与轴退为未知候选。成功结算核对原预留、任务[管理意图](<service-add.md#后台执行与等待>)、派发身份及完整原终态，再投影设备、刷新依赖并保存任务状态。

已确认停止的零位移使用 prepareAddTargetPositionAdvance，复用单任务 PositionAdvance。停止未知时仍发送原零步运动。两条成功路径均可建立后续查询锚点。

AddTargetPositionQueryContext 使用完整定位阶段子集表。Lift 和 Lower 缺少 Z 版本时查询 STATE Z，Move 缺少平台版本时查询 STATE PLATFORM。查询重建相同目标上下文，复核药品内容、预算及完整依赖。查询只更新设备和任务依赖，保留阶段及药品库存依据。

完整 AddStage 定位工厂为 Target 装配专用定位、零位移及查询类。原私存匹配器和重放使用同一工厂重算。AddTargetPositionExecutor 及查询执行器浅继承原核心，范围限定 Target、当前任务版本及目标传输节点。来源定位入口保持 Source 范围。

发送顺序沿用预留刷盘、发送意图、登记、观测及成功结算。UNKNOWN 或结算同步失败保留原定位预留及药品内容，并阻止继续发送。正式恢复中断任务，保留目标预算占用，旧定位候选不能推进。

## 验证

候选测试覆盖三个定位阶段、固定目标管与深度、完整来源依赖和预算保留。关键前提覆盖错误预算、内容、来源、旧依赖及未知针筒。零位移和未知停止分别核对纯推进和零步运动。错误回执或 UNKNOWN 阻止成功结算。

独立模拟 Worker 串联清洗、来源定位、切阀、取液、抬针及目标准备，再执行目标定位。通过原锚点查询补齐平台和 Z 版本，完成下针并完整重放。核对库存、预算、药品内容及液路原值。

故障测试覆盖预留同步前零发送、同步失败及 UNKNOWN。伪造下一阶段或来源依赖在私存及合法哈希重放中拒绝。查询验证错误锚点拒绝且保持状态。恢复验证旧定位预留拒绝及目标预算保留。

运行类型检查、构建、Schema 生成和 lint。Vitest 按文件使用单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
