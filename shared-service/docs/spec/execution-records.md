# 执行记录与诊断

## 记录职责

权威事件日志保存设备发送事实、结果和业务状态。诊断日志保存协议帧与排错信息。状态缓存由权威事件重建。

记录需要回答以下问题：

- 某个请求是否进入发送提交，设备是否登记及执行？
- 本段确认了多少名义量，预算与针筒状态如何变化？
- 当前任务为何暂停，解除阻塞还缺少哪些依据？
- 停止请求在哪个环节等待，结果是否已保存？

文件与发布规则见[持久化规格](<persistence.md>)，客户端按[任务日志查询](<task-log-query.md>)读取有界权威事件元数据。现场核对见[人工核对契约](<../../../docs/spec/reconciliation.md>)。

## 权威记录格式

首版格式版本为 1。记录为 UTF-8 JSON 对象，以 LF 结束。字段采用严格 schema，按 event_type 校验 payload。

| 字段 | 类型及含义 |
|---|---|
| schema_version | 安全正整数，首版为 1 |
| record_seq | 全运行目录连续的安全正整数 |
| event_id | 随机 UUID |
| event_type | 受支持的事件类型 |
| recorded_at | 带时区的 RFC 3339 时间 |
| service_instance_id | 写入进程的 UUID |
| segment_id | 当前日志段 UUID |
| correlation | 适用关联对象 |
| payload | 事件数据 |
| prev_record_hash | 前一条权威记录的 SHA-256 十六进制值 |
| record_hash | 本条记录校验值 |

correlation 按事件需要保存 purpose、session_id、request_id、task_id、action_id、unit_id、operation_id、member_index、logical_operation_id、vision_session_id、pump_run_id、communication_generation 和 pico_request_id。无适用对象的字段省略。

裸 Pico 编号不能独立标识设备操作。编号与本地通信代次、原设备操作始终关联。实例、客户端请求与物理执行分别编号。

record_hash 对去掉该字段后的完整记录采用 RFC 8785 规范 JSON 编码，再对其 UTF-8 字节计算 SHA-256。链连接 prev_record_hash。显式初始化时首条前驱为 64 个 0。

恢复基线携带被替代边界的序号与哈希，后续事件从同一边界继续校验。闭段的首尾序号、首条前驱、尾哈希、字节数和文件哈希进入段目录。

校验用于发现损坏和错误衔接，不作为身份认证。事件值保持 JSON 可精确表达；超出安全整数的精确量使用规范十进制字符串。

## 事件类型

| event_type | 记录内容 |
|---|---|
| simulation_initialized | 模拟设备、库存初始替换值、声明证据 UUID 与固定快照 |
| task_accepted | 原计划、初始液量及固定配置、布局、标定快照 |
| task_control_committed | 暂停、取消、恢复或终态的状态提交 |
| add_lifecycle_committed | 添加的[启动检查](<add-inspection-commit.md>)、[取液准备](<add-intake-commit.md>)及后续批次、清洗交接和[父完成](<add-completion.md>) |
| dropwise_lifecycle_committed | 滴加的[原子启动、首次阶段选择或暂停](<dropwise-inspection-commit.md>)及[来源补取准备](<dropwise-intake-commit.md>) |
| shake_lifecycle_committed | 振荡最后成功回程后的[父动作结果与任务完成](<shake-completion.md>) |
| send_intent | 原生操作、参数、成员、候选编号与发送范围 |
| protocol_registered | 当前代次下已验证的 Pico 登记事实 |
| device_observation | 成员事件、终态、状态、计数及证据来源 |
| device_state_committed | 已刷盘 STATE 事实支持的当前模拟设备状态，见[状态提交](<device-state-commit.md>) |
| effect_committed | 设备影响或纯任务进度的完整业务状态更新；phase 区分 reserve、settle、release、mark_unknown、progress |
| vision_ready_observed | [可信视觉就绪记录](<vision-ready-observation.md>)保存已确认绑定、固定项目回显及相机/模型就绪，保持实体和空窗口 |
| vision_context_committed | 绑定、[加液窗口](<vision-window-commit.md>)和最终判断上下文 |
| vision_conclusion_committed | 视觉结论与有效范围 |
| budget_revision_committed | 授权、现场量、新预算与可选恢复 |
| lab_data_committed | 数据实体、库存人工修改、版本、授权及编辑基线 |
| lab_export_committed | 导出 ID、范围、基线值、版本与文件哈希 |
| vision_project_committed | 项目固定版本、模型与标签引用 |
| vision_result_committed | 终点结果、计算信息、产物索引和录制告警 |
| reconciliation_committed | 核对项、信任依据、案例与任务处置 |
| recovery_committed | 验证边界、新旧实例、原任务中断、物理候选、未决影响、幸存故障停止证据及缺口；保留原观察时间 |
| tail_isolated | 无换行尾片段的隔离依据 |
| baseline_published | 新基线代次及序号、哈希范围 |
| retention_committed | 清理范围、受保护引用及摘要 |
| migration_committed | 输入格式、输出格式、迁移依据和验证范围 |

登记与设备观测保存协议事实，不直接推进动作。对于视觉受控急刹，原段结果和停止控制结果分别关联，再由一次 effect_committed 提交业务影响。

无活动 HALT 作为独立控制操作保存，其发送意图包含目标 0、新鲜状态版本与快照关联。设备停止事实不伪造原普通单元、目标管交付或任务完成。提交只更新有证据支持的设备状态，旧任务终态、库存未知影响和预算占用保持原有核对规则。

预算预留须在设备加液发送意图之前提交。未发送撤回与明确拒绝也使用业务提交释放预留。未知段保留占用与锁定。

## 统一业务提交

effect_committed 使用 commit_id、phase、输入事实的 event_id、结算身份和实体完整替换。reserve 可在设备事实产生前提交，input_event_ids 为空。settle 引用已验证设备事实。progress 保存纯任务进度及可空动作完成结果，input_event_ids 与 settlement_keys 为空。设备结算继续使用 reserve、settle、release、mark_unknown。字段和去重身份见[M1 工程映射](<m1-contracts.md#提交结果与身份>)。

业务提交包含以下内容：

- 设备单元、成员终态和停止控制的关联。
- 各受影响实体的预期版本与完整替换后的值。
- 确认脉冲、固定标定比例与版本。
- 交付量、吸入量、废液排放量及各自去向。
- 预算已用与预留、针筒余量和来源依据。
- 来源库存预留、扣减、批次及已知性。
- 动作进度、task_version、progress_seq 及暂停处置事项。

实体只列本次受影响对象。提交先验证全部旧版本，再一次写入并刷盘。内存状态、查询快照和业务结果随后同时切换到新值。

同一结算身份只生效一次。fact_key 标识原操作的不可变事实，settlement_key 标识原操作在特定阶段的业务结算。重复观测保留原事实身份，矛盾证据触发核对。串行写入器同时检查 commit_id、结算身份和实体版本；恢复重建这些索引。协议证据可被多次引用，客户端请求去重仍只在当前进程有效。

已保存设备事实但缺少 effect_committed 时，恢复保留待核对影响。服务重启仍将原未结束任务标为 interrupted，不自动补业务成功、发送余段或重建可继续运行的任务。

## 精确量与已知性

量值使用整数脉冲、参考纳升、参考脉冲与标定版本重建。比例的整数分子、分母以规范十进制字符串保存，分母大于 0。量未知时数值为 null，另存原因与证据。

每个物理状态保存 knowledge、basis、evidence_ids 和 device_state_version。knowledge 使用 known 或 unknown。basis 区分 command_derived、board_reported、operator_declared、measured 和 simulation_declared。simulation_declared 由[模拟液路重置声明](<simulation-liquid-reset.md>)建立，证据引用该业务事件。

command_derived 与 board_reported 均为名义或板端依据。只有独立测量证据才能使用 measured。设备重启或来源失效时，保留旧值为候选，不继续标为当前已知状态。

## 配置与布局快照

任务受理保存解析后的配置、布局和标定内容，附格式版本与内容哈希。任务使用已提交的 JSON 内容快照，不依赖以后可变的运行文件。

快照只包含本任务需要的运行内容。凭据与完整环境变量不进入快照。重复任务受理沿用原快照，预算修订保持固定快照。

## 诊断记录

诊断日志使用结构化 JSONL，包含时间、level、event、实例和适用关联。level 使用 error、warn、info 或 debug。debug 默认关闭。

默认记录主机与 Pico 收发的完整协议帧、方向、传输长度、解析状态和单调时间位置。收帧后按原字节保留，可用 Base64 表达。坏帧、超长帧和未成帧数据保留有界样本、总长度与截断标记。

逐次串口 read、write 字节分片按需开启。每条分片包含方向、长度、时间和关联，显示是否截断。底层队列上限与保存期限由配置组确定。

正常高频查询帧也记录，但不强制刷盘。已验证的登记、成员结果、终态与关键状态仍保存到权威日志。诊断帧缺失不删除这些事实。

HTTP 与 WS 诊断只记录允许字段，包括操作类型、路由模板、请求标识、结果码和耗时。令牌、认证头、完整请求体和视觉图像不进入诊断日志。

## 耗时与服务诊断

服务使用单调时钟记录本进程内的阶段耗时：

- 请求受理到调度。
- 发送意图刷盘与串口提交。
- 设备登记和执行终态等待。
- 停止请求到停止下发、下发到停止确认。
- 业务提交刷盘与结果通知。

进程重启前后的单调时间不相减。跨实例关联使用记录时间、实例和全局序号。

首版通过服务诊断提供有界计数和耗时直方图。计数覆盖拒绝、未知、诊断丢失、队列容量、刷盘失败和恢复阻塞。标签只使用路由模板、操作类型、结果类型等有限集合，请求标识保留在日志中。

统计包含采样窗口与桶边界，可计算 p50、p95 和 p99。统计可在重启后归零，不能替代权威记录。首版查询通过本机诊断接口提供，外部采集平台由后续需求确定。

## 故障与降级

仅诊断写入失败时，服务继续执行，状态标记 diagnostic_degraded。内存保存失败起止位置、原因、丢失条数及诊断恢复位置。写入恢复后输出缺口记录。

诊断队列有界，溢出同样增加丢失计数并公开缺口。诊断降级不能让权威写入器丢弃记录或忽略刷盘失败。

权威写入失败包括追加和刷盘失败。服务关闭新运动、业务提交与任务推进，冻结旧发送回调。已提交到串口或发送状态未知的请求保留待核对记录。必要同步、查询与故障 HALT 使用[受限停止规则](<../../../docs/spec/at1-control.md#权威存储故障停止>)。

受限停止的发送和结果保存在有限内存中，记录存储事件、原发送意图、通信纪元、编号、发送状态、登记及结果。内存不足时优先保留停止关联及最新状态，公开证据缺口。服务退出可能丢失未持久化证据。

存储恢复后验证发布和日志边界，保存存留的记录与证据缺口，再核对设备和业务状态。故障任务继续锁定，未知占用继续保留。服务已退出时，从已保存的发送意图和最新设备状态重新核对。停止未确认时报告人工干预要求，有限操作的既定截止时间继续生效。

## 版本与验收

记录、基线和段目录各自声明格式版本。未知事件类型、未知实体字段或不支持的必要版本均阻止权威恢复，不能跳过后继续执行。

验收覆盖：

- 单个业务提交的故障注入与重放不重复应用。
- 请求到原生编号的完整关联及名义量精确重建。
- 诊断降级、停止阶段耗时、结构化脱敏与有界输出。
