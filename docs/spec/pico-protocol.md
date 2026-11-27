# Pico 主机协议 AT1

## 范围与状态

AT1 是 AgentTitration（AT）的第 1 主版本设备通信协议，用于共享服务与 Pico 的一对一连接。普通帧使用严格连续的请求编号；启动恢复采用独立的通信同步状态、一次性握手校验值与有序输出屏障。

目标见[固件重写目标](<../../firmware/docs/intent/002-pico-firmware-rewrite.md>)，设备分层见[Pico 固件架构](<../../firmware/docs/spec/pico-firmware.md>)，执行场景见[命令时序图](<pico-execution-sequences.md>)。术语名称与定义见[AT1 词汇表](<at1-glossary.md>)。本规格是正式设计，实机开放以协议与传输验证通过为前提。

## 帧与字段

```text
AT1|kind|id|code|data*CRC16\n
```

| 字段 | 定义 |
|---|---|
| `AT1` | 协议主版本标识，严格匹配 |
| `kind` | Q 请求、A 协议登记确认、R 登记后终态或查询结果、E 事件 |
| `id` | 普通请求为 `1..2147483647`；SYNC 与无请求归属事件为 0 |
| `code` | 操作码、确认码、结果码或事件类型 |
| `data` | 固定顺序字段，无参数为 `-` |
| `CRC16` | 四位大写十六进制校验 |

报文采用 UTF-8 编码的 ASCII 子集。标识允许字母、数字、点、下划线和连字符。逗号分隔字段，分号分隔组成员或查询包装。字段使用受限字符，无任意文本转义。

整数使用十进制，无加号、小数或指数。脉冲为有符号 32 bit 整数，电机速度字段为非负整数角速度（°/s），360 表示每秒一转。活动轴速度上限为 7200 °/s，配置可收紧上限。发送器以 LF 结束，接收器允许 LF 前的一个 CR。

CRC 覆盖帧首 A 至 data 末字节，使用 CRC-16/CCITT-FALSE：多项式 `0x1021`、初值 `0xFFFF`、输入和输出均不按位反转、最终异或值为 `0x0000`。标准向量 `123456789` 的结果为 `29B1`。电机板的字节和校验由独立驱动处理。

增量缓冲、帧长、发送队列和等待期限都有固定上限。受控丢弃到 LF 后才能重新解析完整帧。损坏帧、超长帧或无法解析的帧触发通信未同步状态。

## 连续编号与协议登记

Pico 保存 `last_received_id`，初始为 0。共享服务保存 `last_confirmed_id` 与至多一个 `pending_request`。编号代表协议登记顺序，设备执行结果另外表达。

正常通信的下一新请求编号为 `last_received_id + 1`。共享服务在发送提交点计算候选编号，等待该请求的 A 后才推进已确认编号并发送下一编号请求。

| 收到的请求 | Pico 处理 |
|---|---|
| 帧完整、协议帧头有效、编号恰为预期值 | 登记请求与内容，推进接收编号，先回复 A，再判断业务并产生 R |
| 已登记但参数越界、未 ARM、BUSY 或其他业务拒绝 | 返回 R REJECTED；该编号已经消耗 |
| 编号相同且保留内容相同 | 返回原登记确认及可用结果，接收编号保持原值 |
| 相同编号对应不同内容 | 返回冲突事件，进入未同步状态 |
| 旧编号且结果已覆盖 | 返回 STALE_ID 或 RESULT_EXPIRED 事件，保留当前编号 |
| 新编号大于预期值 | 返回 SEQUENCE_GAP 事件，进入未同步状态 |
| CRC、协议帧头或帧结构损坏 | 丢弃损坏帧，进入未同步状态，编号保持原值 |

请求登记和 A 入队发生在设备副作用之前。所有已登记请求都先发送 `A|id|REGISTERED|-`，包括查询、PING、HALT 和随后被业务拒绝的请求。A 只确认登记事实。

R 按登记顺序的输出约束排在本请求 A 之后。共享服务以匹配的 A 推进确认编号；A 超时、损坏或出现无法解释的 R 时，冻结发送并重新同步。后续 R 作为核对证据处理。

一个普通运动或 PAR 可以仍在执行，同时后续查询、保活与 HALT 已分别登记。接收登记串行，不要求等待前一个设备操作完成。

编号只在 Pico 当前运行期间连续。普通 SYNC 保留编号，Pico 真正重启后恢复初值。实现前需按最坏保活、诊断与停止需求确定预留编号预算，剩余不足时关闭新运动入口。

编号到达上限后保持耗尽状态，SYNC 继续可用。管理端在处理完现场状态后安排重启。预留阈值与耗尽控制流程纳入实机开放验证。

## 发送提交点

共享服务使用唯一发送器。等待提交的请求描述尚未编号。发送器选定请求后固定编号、内容与待确认槽，直到收到匹配的 A 或进入同步。A 未知时保留该请求作为待核对对象。ABORT 与 HALT 优先使用下一个连续编号。共享服务的发送意图和持久化边界见[执行记录](<../../shared-service/docs/spec/persistence-and-recovery.md>)。

## SYNC：主动同步与通信准入

SYNC 使用 `id=0,data=challenge`，直接返回 R。challenge 由共享服务为本次握手新生成，超时后废弃。共享服务使用 16 字节随机量，编码为 32 个小写十六进制字符。目标设备支持的长度上限在实机验收中核对。

Pico 的通信状态为 `UNSYNCED` 或 `SYNCED`，独立于运动模式。启动、损坏帧、向前跳号、编号内容冲突、连接重建或保活失效时进入 UNSYNCED。持续供电时重开 CDC 也须重新 SYNC，保留本次运行已登记的请求编号。进入该状态立即撤销后续运动许可；已受理有限单元按原成员与原截止时间继续。

UNSYNCED 期间仅处理有效 SYNC。其他请求返回 NEED_SYNC 事件，接收编号保持原值。进入未同步状态本身不向电机板发送运动或停止帧。

同步流程如下：

1. 服务冻结旧发送源、旧回调和任务推进，保存已提交请求的待核对记录。
2. 服务在已提交字节之后追加完整 SYNC。必要的行界恢复与驱动写入顺序必须可验证。
3. Pico 在一个调度步骤撤销后续运动许可、转为 SYNCED，并更新状态版本；保留接收编号、当前操作、参考、故障和结果。
4. Pico 取得上述更新后的原子快照，回显 challenge，把回复排在此前入队输出之后。
5. 服务只接受匹配 challenge 的回复，建立新的本地通信纪元，隔离旧快照与回调。
6. 服务采用回复中的 `last_received_id` 作为当前序列基准，按新编号查询状态和保留结果，再决定明确处置。

SYNC 不消耗普通编号，也不作为普通 A 的替代。SYNC 建立通信恢复边界，运动许可另行申请。空闲且无故障时保持 UNARMED；已有 HOLD 或 FAULT 继续保留。同步前正在运行的单元结束后，在许可已撤销的条件下进入 HOLD。

成功处理 SYNC 时，以当前时间启动同一保活窗口，随后由 PING 维持。该窗口使主机有机会收到回复并提交首个连续编号请求。SYNC 和 PING 均不改变当前设备操作的原截止时间。

握手期间只允许一个 SYNC 待回复，等待期间关闭普通请求提交。匹配回复之后的新事件可能来自仍在执行的旧单元，服务按当前活动快照核对。

当前 Pico 运行内的活动编号继续有效。跨同步记录采用本地代次区分；相同裸编号只能作为当前状态中的索引，不能单独证明与旧记录属于同一次执行。

SYNC 回复产生后若 Pico 再复位，通信重新变为 UNSYNCED，下一状态变更请求被拒绝。服务重新使用新 challenge 同步，旧任务仍按已有中断规则处置。

## ABORT 受控急刹

ABORT 使用独立请求编号和 target_id，优先停止获准的单泵 PMOVE。正反向执行量按已验证计数确定；停止成功且原许可仍有效时保留许可。原段未完整执行时返回 ABORTED，不补原段余量。

原段结果与 ABORT 结果分别保存。任务只有在停止、用量、参考及业务提交均满足[视觉契约](<vision-collaboration.md#受控急刹>)时才能继续。PAR 与其他运动不接受 ABORT，故障中断使用 HALT。

目标匹配、许可转换、控制竞争与结果保留遵守[操作与停止契约](<at1-control.md>)。停止或执行量无法确认时撤销许可并锁定；能力实测通过后才开放正常继续。

## 受理确认丢失与 HALT

普通请求发送后，服务在有界期限内等待 A。A 不明时暂停后续编号发送，通过 SYNC 核对接收状态，不自动重发设备命令。

若候选为 n，同步快照的接收编号小于 n，可能是请求未登记，也可能是 Pico 复位后丢失 RAM 记录。服务保留原发送意图和未知影响，结合当前状态核对。接收编号已达到 n 时，登记事实仍需与执行结果分别判定。

HALT 与查询共用连续序列。需要停止但上一 A 不明时，先通过有界 SYNC，取得新基准与当前状态。有活动单元时提交 HALT target_id,0；没有活动单元时，使用 HALT 0,state_version 请求设备停止。目标或版本校验失败后重新查询，不能把旧目标重定向到新单元。停止请求的最坏等待时间包含确认超时和同步过程。

同步超时或传输不可用时，服务保持关闭并报告通信故障。Pico 当前有限操作的执行截止时间仍生效。主机通信恢复不能替代现场停止与人工核对。

## 操作与参数

除 SYNC 外，下表请求均按连续序列登记，并产生 A 与 R。

| 操作 | data 参数顺序 | 行为 |
|---|---|---|
| `SYNC` | `challenge` | 序列外主动同步，直接 R |
| `PING` | `-` | 同步状态下更新主机存活时间 |
| `CAPS` | `page` | 分页查询已验证能力 |
| `STATE` | `resource` | 当前软件快照 |
| `RESULT` | `target_id` | 查询保留的普通执行单元或停止控制结果 |
| `ARM` | `state_version,profile_version` | 建立运动许可 |
| `DISARM` | `state_version` | 空闲时解除许可 |
| `REF` | `resource,position_steps,resource_version` | 人工校对后的参考声明 |
| `RECOVER` | `state_version,profile_version` | 人工处置后解除可恢复锁定，许可仍关闭 |
| `HALT` | `target_id,state_version` | 指定活动单元停止，或经版本检查的无活动设备停止；两种方式均撤销许可 |
| `ABORT` | `target_id` | 受控终结获准的单泵 PMOVE |
| `PROBE` | `board,timeout_ms` | 有界读取电机板状态与计数 |
| `ENABLE` | `board` | 显式使能 |
| `HOME` | `group,speed_raw,timeout_ms[,z_max_steps]` | X（双电机）、Y、XY 或 Z 已配置回零组 |
| `MXY` | `dx,dy,sx,sy,platform_version,timeout_ms[,z_max_steps]` | 双 X 联动，检查 Z 条件 |
| `MZ` | `dz,speed_raw,z_version,timeout_ms` | 有限 Z 相对运动 |
| `PMOVE` | `pump,delta_steps,speed_raw,pump_version,valve_version,timeout_ms[,relative]` | 有限泵运动。`relative=1` 仅供单独的 SYRINGE 校准请求使用。在绝对参考缺失时，以本次发令前读取的板端计数核对增量。继续校验使能、状态、版本、阀位、速度和停止。行程幅值上限为轴跨度与单程上限的较小值。有绝对参考时按普通泵运动检查绝对目标。相对运动保留未知的绝对位置。 |
| `CMOVE` | `delta_steps,speed_raw,camera_version,timeout_ms` | 相机滑台运动 |
| `RMOVE` | `delta_steps,speed_raw,rack_version,timeout_ms` | 试管架运动 |
| `VALVE` | `pulse_width_us,settle_ms,valve_version` | 50 Hz PWM 输出与稳定等待 |
| `PAR` | `count;operation0,args0...;operation1,args1...` | 显式并行组 |

board 为 B1、B2；pump 为 SYRINGE、WATER、UV。逻辑资源包括 SYSTEM、PLATFORM、X、Y、Z、CAMERA、RACK、VALVE。双 X 始终作为一个运动资源。

HALT 固定包含两个字段。指定活动单元时 target_id 为普通请求正编号，state_version=0，按目标编号检查。无活动设备停止使用 target_id=0，state_version 必须为最新的正版本号，并同时检查普通槽为空。其他组合返回 BAD_ARGUMENT。两种目标的原子校验与锁定见[HALT 契约](<at1-control.md#halt-设备停止与控制竞争>)。

ABORT 的 target_id 与 RESULT 的查询目标均为正请求编号；0 只在 HALT 参数中表示没有普通目标。HALT 自身仍使用普通连续正编号。

各操作的活动槽、许可、参考、停止与故障前置条件遵守[操作允许矩阵](<at1-control.md#操作允许矩阵>)。ARM 不要求所有资源先有参考，具体运动和 HOME 校验各自条件。

普通活动槽每次容纳一个设备原语或 PAR。另一个普通设备请求会登记并返回 BUSY 拒绝。查询、PING、ABORT 与 HALT 通过控制分派处理。零脉冲也需通过许可、版本与互锁检查，成功时返回无运动结果。

## 显式并行组

首版 PAR 每组含两个成员，只允许已明确的组合：

| 组合 | 板级下发 |
|---|---|
| MXY 与 PMOVE WATER | 两块板分别提交完整运动帧 |
| PMOVE SYRINGE 与 PMOVE WATER | 合成为板 2 的一条 ALLRUN，保留两个成员的独立结果 |

Pico 先校验全部成员并预留资源，再下发设备帧。组合的开放需通过对应板级验证，液路依据见[固件目标](<../../firmware/docs/intent/002-pico-firmware-rewrite.md>)与[清洗动作](<../../shared-service/docs/spec/command-and-task-lifecycle.md>)。

登记 PAR 后先发送 A。业务校验失败则返回整组 REJECTED，该编号已消耗。跨板组合分别提交，启动不是原子操作。同板双泵组合只提交一条 ALLRUN，不依赖同板动态追加 RUN；完成与停止仍按两个成员分别核对。其他通道的零运动字段按板协议编码，其资源影响需在驱动验证中确认。

一个 PAR 对应一个请求 id，成员下标从 0 开始。截止时间从整组首次设备受理计算，查询和同步不延长原期限。全部成员终态后才能释放普通槽；发生故障则关闭继续启动入口并停止整组。

成员事件为 E MEMBER，使用组 id，data 为：

```text
index,operation,phase,result_code,reason,effect,basis[,member_payload...]
```

phase 为 PENDING、RUNNING、HALTING、TERMINAL。未结束时 result_code=NONE；未启动即终止为 NOT_STARTED、effect=N。

PAR 非拒绝终态的 R data 为：

```text
reason,effect,basis;count;member_record0;member_record1
```

member_record 使用成员事件形状，终态全部为 TERMINAL。全体成功才返回组 OK；任一成员未知则组 UNKNOWN；执行故障且影响明确为 FAILED；显式中断且停止已确认可为 HALTED。成功成员保留原事实。

## 结果字段

R REJECTED 的 data 统一为 `reason,N,SW`，不追加操作字段。其他单条原语和查询的 R data 以 `reason,effect,basis` 开始，再追加下表字段。

R code 为 OK、REJECTED、FAILED、HALTED、ABORTED、UNKNOWN。ABORTED 只表示被有效 ABORT 终结的未完整单泵段。effect 为 N 无设备影响、F 步骤完整完成、P 已知未完整执行、U 影响不确定。basis 为 SW、BOARD、OPERATOR、OUTPUT、UNKNOWN。

执行故障依原命令证据返回 FAILED/N、FAILED/P 或 UNKNOWN/U。未发出运动时可用 N/SW，板端证实已中断时使用 P/BOARD，执行影响缺乏依据时使用 U/UNKNOWN。主动停止仍按 HALTED 或 ABORTED 结案，只有影响已知才能使用这两种终态。HOME 中断后所涉轴参考失效，板端停止计数不能替代归零位置或总运动量。原请求与 RESULT 内嵌结果共用同一终态和证据。

| 操作 | 附加字段顺序 |
|---|---|
| `SYNC` | `challenge,firmware_version,profile_version,last_received_id,comm_state,mode,state_version,active_id,active_operation,active_count,last_terminal_id,active_control_id,active_control_operation,max_frame_bytes,max_parallel_members,heartbeat_timeout_ms,max_operation_ms` |
| `PING` | `state_version,heartbeat_remaining_ms` |
| `ARM`、`DISARM`、`RECOVER` | `state_version,mode` |
| `REF` | `resource_version,ref_kind,reference_steps` |
| `PROBE` | `state_version,board,run_state,counter_source,count0,count1,count2,count3,count4`。Pico 锁存 FAULT 时附加该板各通道的 `Error_Value`，按通道顺序返回，B1 四项，B2 五项。已有结果可仅含计数字段，缺少驱动读回时标为未知 |
| `ENABLE` | `state_version,board,enable_status` |
| `MXY` | `platform_version,dx_requested,dy_requested,dx_sent,dy_sent,xl_board_delta,xr_board_delta,y_board_delta` |
| `MZ`、`PMOVE`、`CMOVE`、`RMOVE` | `resource_version,requested_steps,sent_steps,board_delta` |
| `VALVE` | `valve_version,applied_us,settle_elapsed_ms` |
| `HOME` | `platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est`；执行故障可追加首发样本 |
| `HALT` | `target_id,state_version,mode,b1_stop_state,b2_stop_state,target_operation,target_phase,target_result_code;target_data` |
| `ABORT` | `target_id,state_version,mode,pump,resource_version,b1_stop_state,b2_stop_state,requested_steps,executed_steps,target_phase,target_result_code;target_data` |
| `CAPS` | `page,next_page,resource,unit,can_move,can_home,can_abort,can_halt,can_report_executed_steps,ref_required,min_position,max_position,max_delta,min_speed,max_speed,verified[,home_search_steps,home_park_steps,home_margin_steps]` |
| `STATE SYSTEM` | `state_version,mode,armed,comm_state,last_received_id,active_id,active_operation,active_count,last_terminal_id,active_control_id,active_control_operation,heartbeat_remaining_ms,fault_code` |
| `STATE PLATFORM` | `state_version,platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est,z_safe`；主机软件模拟在末尾附加 `z_stopped`，表示此次查询时 Z 执行单元已停止且无活动停止事务。Pico 固件通过 B1 PROBE 提供停机依据。 |
| `STATE` 单资源 | `state_version,resource_version,ref_kind,estimated_steps,board_steps,board_source,output_us,busy,age_ms,fault_code` |

未知数值为 `?`。板 1 count4 为 `?`。布尔字段为 0 或 1。无普通活动请求时 active_id=0、active_operation=NONE、active_count=0。无主机停止控制请求时 active_control_id=0、active_control_operation=NONE，本地故障仍可处于 HALTING。ABORT 升级为 HALT 时显示 HALT 控制编号。

有普通目标时，ABORT 与 HALT 的 target_data 按原操作解析。控制终态保存原目标的固定终态 data，活动查询保存当前快照。原目标拒绝时使用拒绝头。

HOME 的可选故障后缀用逗号追加 `H1,reason,group,stage,elapsed_ms,channel`，随后按 B1 的 CH1、CH2、CH3、CH4 各给出五个字段 `run,negative_switch,positive_switch,driver_error,pulse_count`。CH1、CH2 对应 X，CH3 对应 Y，CH4 对应 Z。group 为 X、Y、XY 或 Z。stage 为 PRECHECK（启动核对）、SEARCH（搜寻及限位释放）、PARK（Z 回停靠位）或 VERIFY（终点复核）。channel 为可明确归因的通道 1..4，无法定位时填 `?`。限位 0 表示触发、1 表示释放，计数为有符号 32 位整数。运行值和驱动错误沿用 B1 读回值。每项缺失读数均为 `?`。elapsed_ms 为从本次 HOME 启动到冻结样本的非负毫秒数。仅 FAILED 或 UNKNOWN 的 HOME 原终态可带此后缀，旧格式无后缀。直接回执、同号 RESULT 及 HALT 内嵌目标共用同一段原数据。

无活动 HALT 的结果中，target_id=0，target_operation、target_phase、target_result_code 均为 NONE，target_data 为 -。HALT 仍以自身编号返回 R，并可通过 RESULT 查询；不生成编号 0 的普通结果。

ABORT 的 executed_steps 是确认的有符号执行脉冲，不以 sent_steps 代替。控制结果 OK 与原单元成功分别判断，完整规则见[异步结果](<at1-control.md#异步结果与保留>)。

ref_kind 为 NONE、HOME、MANUAL、UNKNOWN。board_source 和 counter_source 为 COMMAND、ENCODER、UNKNOWN；ENCODER 需要明确硬件证据。run_state 为 IDLE、RUNNING、FAULT、UNKNOWN。enable_status 为 CONFIRMED、UNKNOWN。停止状态为 NOT_SENT、SENT、CONFIRMED、UNKNOWN。

CAPS 的 unit 为 STEP、US、NONE，末页 next_page=-1。can_abort、can_halt 与 can_report_executed_steps 分别表示受控单泵中止、设备停止与执行量反馈已验证，值为 0 或 1。服务开放 ABORT 需要对应泵 can_abort=1、can_report_executed_steps=1，并满足当前参考与液路条件。

支持 HOME 的 X、Y、Z 单轴页同时返回有符号搜索量、停靠偏移量和非负增量，单位均为脉冲。搜索量绝对值等于板端轴跨度加停靠偏移量和增量，方向由符号表示。页内上下端点描述板端允许范围，主机使用自己配置的工作范围和本次命令期限。旧页缺这三个字段时，读回标为搜索范围未知。板端已观察到归零中，随后电机停稳但始终未捕获归零限位，原因码为 `HOME_LIMIT_NOT_SEEN`。

并发组合资源为 PAR_MOVE_WATER 与 PAR_SYRINGE_WATER，分别表示跨板移位取水与同板双泵清洗。verified=1 才开放。SYNC 的 max_parallel_members 只表示结构上限。

RESULT 使用包装 `NONE,N,SW;target_id,operation,phase,result_code;original_data`。目标可为保留的普通操作或停止控制。original_data 沿用目标操作形状；活动结果的 result_code=NONE、phase 为 PENDING、RUNNING、ABORTING 或 HALTING，并提供当前快照。终态结果使用固定快照。查询返回核对证据，服务仍按任务恢复规则判定后续操作。

## 事件、版本与缓存

E STATE 使用 id=0，data 为 `state_version,mode,comm_state,active_id,active_count,fault_code`。E ERROR 使用 id=0，data 为 `reason,received_id,expected_id,state_version`。字段不可信时 received_id 为 `?`。登记前的协议错误使用 E ERROR，不能冒充已登记请求的 R。

资源在操作受理导致变化、操作结束、参考变化或可信度失效时递增版本。全局 state_version 还包含普通单元受理、结束，以及通信、许可、模式和故障变化。

单独的协议登记、快照读取与 PING 保活刷新不增加 state_version。HALT 校验本次副作用前的业务版本，检查通过后再改变许可、模式与版本，避免自身登记使版本条件失效。

SYNC 完成后重新取得有效版本。版本在 Pico 本次运行内单调，耗尽与重新初始化按[版本规则](<at1-engineering.md#资源与数字>)处理。

Pico 在 RAM 中保存普通单元、停止事务、最近停止终态和最近协议请求，容量与覆盖条件见[结果保留规则](<at1-control.md#异步结果与保留>)。普通 SYNC 保留这些内容；故障关联结果固定保留，诊断不覆盖。请求比较使用完整规范化字段，CRC 只用于帧完整性。

跨同步使用通信纪元区分记录。Pico 重启后须重新核对控制板状态与历史影响。

## 实机开放前置条件

以下条件必须通过模拟与目标运行时验证：

- 两端端到端有序，已交付字节不会被重新播放。
- 旧已提交帧位于 SYNC 之前，旧应答不能越过匹配同步屏障后重新注入。
- 同步控制严格等待回复，冻结期间没有旧 ARM 或运动帧从其他发送源进入。
- 每次软复位、硬复位和通信重建都恢复 UNSYNCED。
- A 丢失、业务拒绝、损坏帧、向前跳号、同号冲突和握手中复位均按契约处理。
- 主动同步保留运行中的有限操作与接收编号，原截止时间持续生效。
- 主机与 Pico 的等待期限、输出上限和帧界恢复均有界。

对应能力通过验证后开放。目标运行时为 Pico / Pico H、MicroPython 1.24.1。期限数值、challenge 上限及控制板完整反馈按[开放条件](<at1-control.md#期限编号与开放条件>)实测后固定。

错误码至少包括：

```text
BAD_FRAME BAD_CRC FRAME_TOO_LONG VERSION_UNSUPPORTED BAD_ARGUMENT
NEED_SYNC SEQUENCE_GAP ID_CONFLICT STALE_ID RESULT_EXPIRED ID_EXHAUSTED
BUSY NOT_ARMED NOT_REFERENCED STALE_STATE PROFILE_MISMATCH
RANGE_VIOLATION INTERLOCK UNSUPPORTED RESOURCE_CONFLICT TARGET_MISMATCH
BOARD_TIMEOUT BOARD_PROTOCOL BOARD_FAULT EXECUTION_TIMEOUT STOP_UNCONFIRMED
```

以下示例省略 CRC，假定同步返回 last_received_id=20：

```text
AT1|Q|0|SYNC|fresh_challenge
AT1|Q|21|PAR|2;MXY,1000,0,500,500,7,5000;PMOVE,WATER,2000,1200,4,0,5000
AT1|A|21|REGISTERED|-
AT1|Q|22|HALT|21,0
AT1|A|22|REGISTERED|-
```

另一个独立场景中，服务已取得 last_received_id=8、active_id=0、state_version=37 的最新快照：

```text
AT1|Q|9|HALT|0,37
AT1|A|9|REGISTERED|-
```

Pico 在副作用前再次检查空槽与版本。该请求的控制结果归属编号 9，原普通结果保持不变。

示例只解释字段。实际参数以已验证的资源范围为准。

横移及含横轴的归零可携带 z_max_steps，表示向下为正的 Z 坐标中允许横移的最深绝对脉冲。省略为 0。板端按参考、静止、故障、原始计数和 Z 行程核验该条件，同时核对所选归零组。STATE PLATFORM 的 z_safe 继续表示默认阈值 0 的条件。旧固件只接受原字段数；主机不得把被拒绝的非零阈值视为生效。
