# 清洗双泵三实体提交

## 范围与闭合草稿

[双泵候选](<clean-parallel-pump.md>)接入模拟业务提交和重放。完整成功发布空针筒、两泵物理依据及 WATER 精确库存。设备发送遵守[双泵执行器](<clean-parallel-pump-executor.md>)，单成员独立业务结算另行接入。

SimulationEffectOperation 新增 CleanParallelPump，值为 clean_parallel_pump。SimulationCleanParallelDraft 和对应记录固定任务、设备、WATER 库存三实体替换。预留输入事件为空，成功结算输入固定为成员 0、成员 1、组终态三个事件。

每份草稿保存成员 0 和成员 1 的两个结算键。载荷保存 reserve 或 settle、空 action_result 及原 now_ms。草稿、日志校验器和生成入口使用完整静态表，新变体加入公共联合，原变体保持原值。

## 共用原事实关联

原单成员事实关联函数迁为 reservedEffectEvidence，接受 DeviceUnit 或 ParallelUnit。调用方继续提供原单元和资源列表，原意图、登记及观测规则保持原值。共用改动先验证并单独提交。

双泵按三个输入事件分别读取已刷盘观测。每份观测均须关联原三实体预留后的 SendIntent 和 ProtocolRegistered，顺序满足预留、意图、登记、观测。

原意图须保存同一命令、两个成员影响、资源列表及完整快照哈希。原预留提交身份须包含在 reservation_commit_ids 中。任务、动作、单元、操作、实例、通信代次和 Pico 编号沿用[取液提交规则](<intake-pump-effect-commit.md>)。

三份事实须绑定同一操作身份。成员下标、组内载荷及完整成功条件由原双泵候选复核。缺少任一已刷盘事实或登记时，私存拒绝成功结算。

## 私存重算与原子发布

预留从当前私存任务、设备和全部库存调用静态双泵工厂。完整 ActionType 表选择 Add、[独立 Clean](<standalone-clean-parallel-pump.md>) 或未支持类。Add 沿用完整 AddStage 表选择前置 create 或[后置 createPost](<post-clean-parallel-pump.md>)，构造 CleanParallelReservation；Clean 构造独立单层进度的 StandaloneCleanParallelReservation。当前私存须无其他在途单元，候选须与草稿的实体、结算键及输入事件完全相同。

预留基值保存原任务、设备及库存集合，支持清洗来源和 WATER 来源独立。两个预留键须指向同一原提交，基值索引与三实体在同步成功后一起发布。

结算从私存原基值重建同一专用预留，读取三个原事实，再按原 now_ms 重算成功候选。库存扣减、空内容、两泵投影和 lift_after 均须与草稿相同。

同步前保持此前发布状态，同步成功后一起发布三实体和索引。同步失败保留此前发布状态。原提交同内容重试返回原回执，两个成员结算身份分别去重。

## 重放与恢复

重放复用同一草稿校验器、原事实关联和私存匹配器。具有合法哈希但业务替换失配的记录须被拒绝，有效前缀和原实体保持原值。

状态交接深复制原基值和事实，副本可独立重算。正式恢复中断任务，保留原双泵在途和 WATER 库存占用。两泵和针筒内容保持未知，WATER 来源库存保留未决操作。独立的清洗来源库存保持原值，恢复后的实体拒绝原成功草稿。

## 验证

持久化夹具依次提交取液阀、取液泵、原期限等待和排液阀，再提交双泵预留及完整成功。主路径核对空针筒、成员依据、精确库存、完整依赖和预算原值，并完整重放和重试。

验证共用及独立来源，独立来源须保留清洗库存和依赖。故障覆盖缺少登记或成员事实、篡改库存或抬针阶段、同步前后可见性及同步失败。合法哈希篡改须被重放拒绝，状态交接须保持源状态独立，正式恢复须保留占用并拒绝旧候选。

回归双泵纯候选、清洗取液持久化及共用事实调用路径。执行 npm run typecheck、npm run generate 和 npm run lint，定向测试使用 Vitest 单 Worker。同一功能最多 3 轮关键验证。方案与代码分别提交。
