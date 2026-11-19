# 滴定有限段持久化与派发

## 范围

将[有限段候选](<titration-segment.md>)接入原日志队列、真实模拟Pico及完整重放。成功链为当前真实视觉绑定复核、任务/设备预留刷盘、发送意图刷盘、原登记和终态保存、完整成功两实体结算。段完成后窗口保持关闭；[后续窗口](<next-vision-window.md>)以原完整段和当前实体重新发布，补取、急刹、最终判断及正式滴定服务分别接入。待用户决策事项：无。

## 严格契约

TitrationSegmentWriteSchema保存request、execution_identity、commit_id和now_ms；身份与规范请求复用原模型。SimulationEffectOperation增加TitrationSegment=titration_segment，事件仍为effect_committed，分Reserve和Settle两种闭合草稿/记录Schema并加入模拟联合、生成及静态操作表。changes固定任务/设备两个已有实体，action_result=null，payload保留request、binding、window_commit_id和now_ms；两阶段input_event_ids恰为一个原窗口或原终态event_id，settlement_keys沿用本单元的单成员阶段键。

correlation固定task_id、action_id、request_id、vision_session_id、logical_operation_id、unit_id、operation_id、member_index=0及当前communication_generation，settle增加本次pico_request_id。原请求内容不能在结算时改变。codec核对外壳service_instance_id与request实例；完整业务匹配重建全部关联和替换。通用pump仍不装配Titrate。

SavedTitrationSegment按request_id保存原Reserve草稿/回执及可空Settle草稿/回执。readTitrationSegment返回独立历史副本，不构成发送授权。重复request_id、相同规范request和原真实绑定返回原处理结果；内部重新分配的提交/单元身份不能触发重复运动，内容冲突拒绝。

## 私存与完整事实

独立TitrationSegmentLedger保存原预留前任务/设备、原窗口、请求、阶段记录与已消费窗口。Reserve从实际私存实体和该任务最后窗口重建TitrationSegmentReservation，并要求窗口仍为latest、原绑定一致、请求/操作/窗口未消费且全部任务无在途单元。重建完整草稿逐值比较；公开DTO不能替代私存。

Settle 从原私存基值重建预留。设备须与预留结果一致。任务须与原预留一致，或仅包含该段[已登记后的暂停或取消意图](<titration-budget-management.md>)。运行期在任务管理的串行边界读取当前实体并生成结算候选。重放在相同的实体前提下重建候选。

事实按 `request_id`、`vision_session_id` 和 `logical_operation_id` 过滤。`reservedEffectEvidence` 核对原预留、命令、成员影响、快照哈希、资源、服务实例、通信代次、编号及意图、登记和终态的日志顺序。完整完成使用原 PMOVE 终态引用。受控急刹依次引用原 PMOVE 终态和直接取得的 ABORT 终态。两条路径使用同一段的 Settle 阶段键。

急刹结算核对 ABORT 的独立意图、登记和直接终态属于原任务、动作及请求范围。ABORT 使用同一通信代次、不同的操作 ID 和较新的 Pico 编号，意图的 target_operation_id 和 target_id 分别匹配原段操作 ID 和 Pico 编号。控制意图使用相同快照，保持空单元、空资源、空成员与空预留引用。原登记先于控制意图，原终态先于控制终态，两条终态属于同一存储代次。RESULT 读回保留为诊断事实。账本从私存事实重建候选并逐值比较，缺失或不一致的证据保留预留供处置。

受控急刹结算适用于已确认部分执行量的模拟单泵 SYRINGE 段，包含零步执行。完整完成采用原结算。急刹后以 [有限段计量规则](<titration-segment.md#受控急刹计量>) 更新任务和液路，窗口保持关闭。运行期停止触发、未发送撤回、补取急刹与视觉响应分别接入。

索引和基值在append+sync成功后与实体一起发布，fork深复制；同步失败保持旧实体/索引及持久边界。完整replay沿用同一重算。正式恢复保留段历史、在途与预算占用，任务中断及物理失效后不能用旧候选继续结算或自动重发。

## 实时入口和发送门禁

TitrationVisionSession增加connectedBinding(binding_id)，仅从真实私有状态确认项目已Ready、未取消且仍独占原连接，返回加载绑定；该方法允许任务/设备随正常提交推进，不代替当前机械状态检查。ready仍采用原实体逐值校验。所有可信读取均通过原型方法，覆盖实例方法或伪造原型不能生成授权。

JournalWriter.reserveTitrationSegment(session,binding_id,input)是Reserve唯一写入口。通用commit拒绝该阶段DTO，Settle可经通用commit但仍须完整私存事实。专用入口先核对身份、服务和历史请求，再读取当前connectedBinding、latest窗口及实际实体构造草稿；进入原私有提交队列后，准备和追加前再次检查实时绑定。相同请求仅返回原回执，不能重派发。

首次Reserve成功返回前在写入器私有内存保存该操作的连接guard，成功Settle发布后移除。allowDeviceSend只读复核全部活动guard；恢复不复制旧进程guard。JournalDevicePolicy对具备该能力的写入器同时核对guard和原故障/存储代次，未具备视觉段能力的事实源保持原授权范围。该检查由原AT1发送器在意图刷盘后、实际写入前再次调用，绑定失效仅允许受限停止。guard不作为可序列化客户端字段或运行时类型处理器注册。

## 执行器

TitrationSegmentExecutor通过结构化Store接口使用原writer、device、recorder、authorization及固定快照引用；Store.status提供当前storage_epoch与fault。发送许可随实时连接变化，登记/终态回执及成功结算按存储健康、同代次和原设备事实判断；视觉连接在设备完整完成后失效时，仍保存已确认量并保持窗口关闭。execute(session,binding_id,{request,execution_identity,reserve_commit_id,settle_commit_id})串行处理一个段。已登记同请求只查询专用Reserve去重结果，已结算返回原成功回执，未结算返回Pending；均不重新派发。

新段先保存纯预留，再经专用入口刷盘。回执同存储代次且当前两实体仍匹配时，执行器复核实时连接、通信代次和发送授权，再提交原单元。原发送器负责意图刷盘和最终授权，执行器保存真实登记和终态后构造 Settle。结算成功返回 Succeeded。存储故障、未知结果或事实失配时，执行器保留占用并阻塞该实例。

执行器可以同时接收本段的受控急刹信号。该信号由绑定该请求的运行驱动提供。执行器保存原段登记、确认设备通信代次和存储代次仍有效后，使用独立操作 ID 提交 ABORT。原 PMOVE 已有明确终态时直接按原结果处理。已提交 ABORT 时保存其独立登记，并等待原段和控制终态。先记录原终态，再记录控制终态。ABORTED 原终态须通过双事实结算。完整 OK 沿用原结算。原段未知时使用锁定暂停。运行期发送仍由视觉连接和存储授权决定，绑定失效时使用故障 HALT 路径。

执行器收到同段的急刹信号时，在提交设备票据前再次检查。若原预留已刷盘且设备票据尚未提交，执行器通过专用写入入口提交未发送结算。该入口核对原视觉绑定与当前存储代次，使用同一 Settle 阶段键，关联原操作 ID、不带 Pico 编号，并以预留回执为唯一输入事件。账本要求原段无发送意图、登记及设备观测，在实际预留实体上重建零步结算。设备恢复预留前的已知物理依据，任务释放全部预留，累计已用量保持原值，窗口继续关闭。写入器拒绝该段结算后到达的发送意图。已提交设备票据时，按已登记急刹或原终态路径处理。

关键验证使用真实 AT1 端口和模拟 Pico，覆盖预留刷盘期间撤回、零发送、释放预留和重放，以及已登记后独立保存 ABORT 并结算部分量。视觉尚未交付的请求与补取过程使用各自的取消边界。

## 验证

主Agent维护契约、私存和writer；执行器及新测试可并行在分离文件中编写，含主Agent最多3个活跃Agent。静态审查只报确定Required/Critical，命令验证统一由主Agent执行。

关键路径覆盖原两条真实Worker机械准备、真实模拟视觉和窗口，再实际执行有限段，检查精确预算/针筒及来源库存、整链重放和去重零重复运动；伪造会话/通用DTO/旧窗口拒绝；排队或意图刷盘期间失去连接时零发送；运动完整完成后断连仍保存确认量；两阶段sync失败、合法结构/hash篡改与正式恢复保留未知预算及旧候选拒绝。

统一typecheck、generate（含构建）、lint；Vitest新有限段持久化/执行器及原候选、窗口回归按文件forks、单Worker、8GiB。同功能最多3轮关键验证，方案与代码分别提交，保留用户既有变更与旧运行数据。M1-G2全部验收后暂停交用户人工审查。
