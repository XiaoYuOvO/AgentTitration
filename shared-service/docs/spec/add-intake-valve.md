# 添加首次来源取液阀

## 范围

[来源定位](<add-source-position.md>)完成下针后，传输处于 valve。本功能接通添加首次网格来源的取液阀。成功后父阶段为 Aspirate，传输为 pump，[来源取液泵](<add-intake-pump.md>)承接该进度。

阀候选、持久化及发送复用现有两实体流程。正式服务的计划准入继续由服务装配决定。

## 共用来源上下文

先提取 AddSourceContext，再单独提交切阀功能。共用上下文保存固定任务和冻结的当前任务、设备及传输进度。当前 Source 批次、来源身份、唯一预算及针筒前提沿用[来源定位规格](<add-source-position.md>)。

共用上下文核对来源位置身份，不选择传输阶段。AddSourcePositionContext 浅继承共用上下文，继续只接受 lift、move、lower，保留原错误、暂停、依赖及定位行为。查询继续消费定位上下文。

AddIntakeValveContext 消费共用上下文，再要求传输阶段为 Valve。结构错误映射为 WaterValveError.InvalidState，实时前提不足映射为 PreconditionFailed。原定位 TransferPositionError 通过既有错误映射处理。

## 切阀前提

空针筒、当前针筒前提和完整来源依赖须匹配。设备须同步、空闲、运动许可有效且无未决影响。VALVE 能力和阀版本须有效。

XYZ 均须具有有效参考、已知位置和已确认停止依据。当前位置须等于固定网格来源坐标和动作 depth_z。目标从固定快照重新解析。

阀参数使用 actions.transfer_valve.intake_us 和 settle_ms。取液与排液输出须不同，配置缺失时拒绝。来源切阀不使用前置清洗阀参数。

定位时捕获的药品库存版本随切阀保留，切阀不重新选量。实际取液前另行复核当前库存。

## 候选与成功结算

AddIntakeValveReservation 保存切阀前的共用来源上下文。预留使用原 ValveUnit，节点为传输子节点。父和传输子进度保存本单元在途身份。阀输出及整体液路按原规则退为 operation_unknown 候选，针筒内容保持原值。

unit.next_progress 保存 Aspirate/pump，父 node_index 增加 1，选量和确认量保持原值。成功结算要求设备等于原预留值，任务等于原预留值或仅包含登记后接受的[管理意图](<service-add.md#后台执行与等待>)。使用原事实、派发身份及液路基值结算，同步保存任务状态。

成功只接受匹配命令的完整 VALVE OK 终态。输出、递增阀版本及稳定时长沿用原核对规则。结算清空两级在途，刷新完整取液依赖，并沿用内部切阀的来源依据规则。库存、预算及针筒内容保持原值。

## 工厂与发送

createValveReservation 按完整 ActionType 表选择工厂。添加工厂再按[完整 AddStage 表](<valve-effect-commit.md#预留与基值>)分派，Source 使用 AddIntakeValveReservation。目标排液阀的前提及阶段见[目标排液阀规格](<add-dispense-valve.md>)。

AddIntakeValveExecutor 浅继承 ValveExecutor。独立范围核对 Source、当前任务版本、动作身份及传输子节点。原清洗执行器继续限定 PreClean。准备阶段错误普通拒绝，发送后不确定结果保持阻塞。

私存匹配和重放继续从原任务、设备及 valve_before 重算。预留、意图、登记、观测及结算的顺序沿用[阀提交契约](<valve-effect-commit.md>)，不新增日志格式。

## 验证

共用上下文提取后，先回归来源定位纯候选及独立 Worker 发送。切阀关键验证再串联独立 Worker 的清洗、准备、来源定位和 VALVE，核对 Aspirate/pump、完整来源依赖、零预算占用及重放。

纯候选覆盖未到来源、非空针筒、旧依赖及错误配置拒绝。错误输出、旧阀版本、稳定时间不足和 UNKNOWN 终态拒绝成功结算。

持久化验证覆盖同步前零发送、结算同步失败及 UNKNOWN 保留预留。伪造来源依赖或下一阶段在实时写入及合法哈希重放中拒绝。正式恢复后拒绝尚未提交的旧阀候选。回归原清洗和加水阀执行器。

类型检查、构建、Schema 生成和 lint 使用项目入口。关键测试按文件执行 Vitest forks、单 Worker 及 8 GiB 堆上限。同一功能最多 3 轮关键验证。
