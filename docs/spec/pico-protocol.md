# Pico 主机协议 LW1

## 范围

LW1 用于一对一连接的共享设备服务与 Pico。客户端身份和权限由共享服务管理。Pico 处理设备原语、显式并行组、请求关联与故障锁定。

目标见[固件重写目标](<H:/llw_mcp-main/docs/intent/002-pico-firmware-rewrite.md>)，执行模型见[Pico 固件架构](<H:/llw_mcp-main/docs/spec/pico-firmware.md>)。电机板的 UART 协议独立适配，依据见[外围硬件资源与接口](<H:/llw_mcp-main/docs/spec/peripheral-hardware.md>)。

## 帧与类型

```text
LW1|kind|boot|id|code|data*CRC16\n
```

| 字段 | 约束 |
|---|---|
| `LW1` | 主版本标识，严格匹配 |
| `kind` | `Q` 请求、`A` 受理、`R` 终态或查询结果、`E` 事件 |
| `boot` | 本次 Pico 启动标识，16 位十六进制 |
| `id` | 请求关联整数，范围 `1..2147483647`；HELLO 和无请求归属事件用 `0` |
| `code` | 请求操作、结果代码或事件类型 |
| `data` | 固定顺序字段；无参数为 `-` |
| `CRC16` | 四位大写十六进制校验 |

线上使用 ASCII 子集，以 UTF-8 编码。标识只允许字母、数字、点、下划线和连字符。逗号分隔记录字段，分号分隔并行成员或查询包装。字段不包含管道符、星号、空白或换行，无任意文本转义。

请求整数使用十进制，无加号、小数或指数。脉冲为有符号 32 位整数，速度使用非负原始字段。设备配置施加实际允许范围。人工处置说明留在共享服务。

发送器以 LF 结束。接收器允许 LF 前的一个 CR，其余控制字符拒绝。校验字节段为帧首 `L` 至 data 末字节的闭区间。

CRC 使用 CRC-16/CCITT-FALSE：多项式 `0x1021`，初值 `0xFFFF`，不反射，结果不异或。标准向量 `123456789` 的结果为 `29B1`。电机板仍使用独立的字节和校验。

增量接收缓冲有固定上限，不用阻塞式 readline。超长或损坏帧丢弃至明确行界，不执行。不能信任关联字段时，只发限流的错误事件。帧长必须容纳完整并行终态，不能只按单条命令估算。

## 启动、编号与保活

`HELLO` 使用 `boot=0,id=0,data=challenge`。challenge 由共享服务为每次握手新生成，格式为受限 ASCII 标识，长度上限在资源配置中固定。Pico 只读返回该 challenge、实际 boot、版本、编号高水位及能力上限。其余请求必须匹配当前 boot。

连接、重连或服务重启后，共享服务先关闭本地普通发送入口，冻结旧回调并撤销未发送帧。已经可能发送的旧单元保留原记录，不能因重新握手认定未执行。共享服务在已提交字节之后发送一个 HELLO，等待匹配回复，不同时排队 ARM、REF 或运动请求。超时后本次 challenge 失效；再次握手使用新的 challenge。

Pico 使用同一个有序输出器发送协议帧。在处理 HELLO 的调度边界读取快照，并将回复排在此前已入队帧之后。输出满时有界失败，不能让握手回复越过旧帧。共享服务忽略不匹配 challenge 的发现回复，旧回调不得推进新流程；匹配回复只建立本次发现边界，不表示设备已就绪。

HELLO 不申请运动许可，不续期保活，不停止在途操作，不清除故障、结果或编号高水位。已有操作在 HELLO 之后产生的事件继续携带原 boot 和 id，按原操作记录核对，不能直接推进新任务。该屏障依赖有序输出，跨复位缓冲行为仍需目标运行时验证。

boot 应在各次启动间区分，生成方式及碰撞或复用保证仍待目标运行时验证。固定芯片 ID 不能作为启动标识。当前保留逐帧 boot，不引入无 boot 候选方案的主动 SYNC 或控制会话。

共享服务统一分配递增 id，按实际帧发送顺序使用，不在同一 boot 内复用。匹配 HELLO 后，根据返回的高水位及自身已分配上界继续编号，再查询当前状态与保留结果。相同 boot 内不能因握手清零编号。旧任务不自动重发。握手完成不自动 ARM，不解除 HOLD、FAULT 或服务端未知结果锁定。

除 HELLO 外，格式与校验有效的新请求都推进编号高水位，包含查询、保活及业务拒绝。编号不可回绕；耗尽时拒绝新操作，由管理流程处置，不自动重启设备。

优先控制请求不得使较小编号的暂缓帧在其后发送。尚未发送的旧帧应撤销并留存发送边界记录。

`PING` 只更新主机存活时间，不发送电机板命令。重复或过期编号不续期。保活期限是通信故障检测参数，不表示控制权租约。恢复保活不自动解锁。

## 受理与结果

一个普通请求表示一个执行单元：单条原语或显式并行组。普通执行单元校验通过后返回 A，结束后返回 R。查询直接返回 R。受理不证明硬件已开始或完成。

R 的 code 为 `OK`、`REJECTED`、`FAILED`、`ABORTED` 或 `UNKNOWN`。`REJECTED` 仅用于有依据确认尚未产生设备副作用的拒绝。

单条原语结果 data 为：

```text
reason,effect,basis[,operation_payload...]
```

- reason 为稳定错误码，无错误为 `NONE`。
- effect 为 `N` 无设备影响、`F` 请求步骤完整完成、`P` 已知未完整执行、`U` 影响不确定。
- basis 为 `SW`、`BOARD`、`OPERATOR`、`OUTPUT` 或 `UNKNOWN`。

控制板反馈和输出已应用不等于真实机械测量。未知数值用 `?`。受理后终态保留该操作的附加字段位置；业务拒绝可只返回统一三项。

## 控制与查询

| 操作 | 参数顺序 | 行为 |
|---|---|---|
| `HELLO` | `challenge` | 原样回显本次校验值，发现当前启动、版本及编号边界 |
| `PING` | `-` | 主机保活 |
| `CAPS` | `page` | 分页查询能力及验证状态 |
| `STATE` | `resource` | 查询软件快照及数据年龄 |
| `RESULT` | `target_id` | 查询当前执行单元或最近普通终态 |
| `ARM` | `state_version,profile_version` | 申请运动许可，不自动使能 |
| `DISARM` | `state_version` | 空闲时解除许可，运动中不隐式中断 |
| `REF` | `resource,position_steps,resource_version` | 人工校对后的参考声明，不移动设备 |
| `RECOVER` | `state_version,profile_version` | 人工处置后解除可恢复锁定，保持未授权运动 |
| `ABORT` | `target_id` | 旁路中断整个在途执行单元 |

RESULT 与 ABORT 的目标是整个普通请求 id。并行成员不另建请求 id，首版不提供只停止某个成员的接口。

STATE 不暗示刚完成硬件查询。需要读取电机板时使用 PROBE，占用普通执行槽。REF 和 RECOVER 不由普通实验自动调用，人工授权记录留在共享服务。

## 单条设备原语

| 操作 | 参数顺序 | 约束 |
|---|---|---|
| `PROBE` | `board,timeout_ms` | 显式读取状态与计数，不要求运动许可 |
| `ENABLE` | `board` | 显式使能，不建立参考 |
| `STOP` | `-` | 顺序停止两块板，保持 PWM |
| `HOME` | `group,speed_raw,timeout_ms` | 只开放已验证回零组 |
| `MXY` | `dx,dy,sx,sy,platform_version,timeout_ms` | 双 X 联动，检查 Z 安全条件 |
| `MZ` | `dz,speed_raw,z_version,timeout_ms` | 有界 Z 相对运动 |
| `PMOVE` | `pump,delta_steps,speed_raw,pump_version,valve_version,timeout_ms` | 校验泵行程及适用阀状态 |
| `CMOVE` | `delta_steps,speed_raw,camera_version,timeout_ms` | 相机滑台相对运动 |
| `RMOVE` | `delta_steps,speed_raw,rack_version,timeout_ms` | 有界试管架运动 |
| `VALVE` | `pulse_width_us,settle_ms,valve_version` | 50 Hz PWM，脉宽与等待受限 |

board 为 `B1`、`B2`；pump 为 `SYRINGE`、`WATER`、`UV`。逻辑资源还包括 SYSTEM、PLATFORM、X、Y、Z、CAMERA、RACK、VALVE，不开放左右 X 独立运动。

无阀依赖的泵使用 `valve_version=0`。注射泵匹配有效阀输出版本。阀输出不能证明实际到位或接管正确。

零脉冲不发运动帧，不改变未变化的资源版本。非零运动检查所需参考、方向、行程和速度。HOME 无已验证能力时拒绝，不隐式替换成回移或清零。

普通执行槽占用时，另一普通请求返回 BUSY，不在 Pico 排队。查询、PING 与 ABORT 仍可处理。

## 显式并行组 PAR

PAR 的 data 为：

```text
count;operation0,args0...;operation1,args1...
```

首版 count 为 2，只开放经过验证的跨板组合：一个 MXY 与一个 `PMOVE WATER`。固定独立水路依据见[固件重写目标](<H:/llw_mcp-main/docs/intent/002-pico-firmware-rewrite.md#L22>)。成员顺序按输入保存，下标为 0、1。

PAR 使用一层固定成员列表，成员仅为上述两个运动原语。组合按已验证能力开放；同板并发及其他组合须先补充验证和规格。

Pico 先校验全部成员、资源版本、运动许可、机械与液路条件，再整体预留资源并返回 A。校验失败则整组拒绝，无成员开始运动。

受理后在两路 UART 上分别启动成员并持续推进。UART 事务各自串行，电机执行可重叠。启动不是原子操作，不承诺同时到达硬件。先启动的成员可能已经运动，而另一个成员随后启动失败。

成员截止时间从整组首次受理起计算，不因查询或重复请求延长。单个成员完成不释放整个普通执行槽。全部成员取得终态后才结束组；任一故障立即关闭继续启动入口，并尝试停止整组。

成员事件使用组 id、code 为 MEMBER，data 为：

```text
index,operation,phase,result_code,reason,effect,basis[,member_payload...]
```

phase 为 `PENDING`、`RUNNING`、`ABORTING`、`TERMINAL`。活动成员的 result_code 为 NONE。未启动即终止的成员使用 `NOT_STARTED`，effect=N。其他终态使用 OK、FAILED、ABORTED、UNKNOWN。

PAR 的 R data 固定为：

```text
reason,effect,basis;count;member_record0;member_record1
```

member_record 与成员事件字段相同，且全部为 TERMINAL。成员附加字段沿用其原语结果。成员事件可先后到达，整组 R 是推进后续实验的依据。

全部成员成功才返回组 OK。任何成员结果未知，组结果为 UNKNOWN。无未知但发生执行故障则为 FAILED；显式中断且停止已确认可为 ABORTED。已成功的成员保留成功事实，不统一改成中断。

## 附加结果字段

| 操作 | 单条原语或查询的附加字段 |
|---|---|
| `HELLO` | `challenge,firmware_version,profile_version,state_version,mode,highest_id,max_frame_bytes,max_parallel_members,heartbeat_timeout_ms,max_operation_ms` |
| `PING` | `state_version,heartbeat_remaining_ms` |
| `ARM`、`DISARM`、`RECOVER` | `state_version,mode` |
| `REF` | `resource_version,ref_kind,reference_steps` |
| `PROBE` | `state_version,board,run_state,counter_source,count0,count1,count2,count3,count4` |
| `ENABLE` | `state_version,board,enable_status` |
| `STOP` | `state_version,b1_stop_state,b2_stop_state` |
| `MXY` | `platform_version,dx_requested,dy_requested,dx_sent,dy_sent,xl_board_delta,xr_board_delta,y_board_delta` |
| `MZ`、`PMOVE`、`CMOVE`、`RMOVE` | `resource_version,requested_steps,sent_steps,board_delta` |
| `VALVE` | `valve_version,applied_us,settle_elapsed_ms` |
| `HOME` | `platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est` |
| `ABORT` | `target_id,state_version,b1_stop_state,b2_stop_state,target_phase` |
| `CAPS` | `page,next_page,resource,unit,can_move,can_home,ref_required,min_position,max_position,max_delta,min_speed,max_speed,verified` |
| `STATE SYSTEM` | `state_version,mode,armed,link,active_id,active_operation,active_count,last_terminal_id,heartbeat_remaining_ms,fault_code` |
| `STATE PLATFORM` | `state_version,platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est,z_safe` |
| `STATE` 单资源 | `state_version,resource_version,ref_kind,estimated_steps,board_steps,board_source,output_us,busy,age_ms,fault_code` |

板 1 的 count4 使用 `?`。sent_steps 只表示完整下发帧中的脉冲；board_delta 需有已验证的计数依据。阀结果仅表示输出应用与稳定等待结束。

ref_kind 为 NONE、HOME、MANUAL、UNKNOWN。board_source 和 counter_source 为 COMMAND、ENCODER、UNKNOWN；编码器来源需明确证实。run_state 为 IDLE、RUNNING、FAULT、UNKNOWN。enable_status 为 CONFIRMED、UNKNOWN。

停止状态为 NOT_SENT、SENT、CONFIRMED、UNKNOWN。link 为 NONE、VALID、EXPIRED。布尔值为 0 或 1。计数或位置不适用时用 `?`，无活动请求时 active_id=0、active_operation=NONE、active_count=0。

CAPS 的 unit 为 STEP、US、NONE，末页 next_page=-1。并发能力使用资源标识 `PAR_MOVE_WATER`，verified=1 才可开放。HELLO 的 max_parallel_members 表示结构上限，不代替组合验证。

RESULT 的 data 使用以下包装，前两个分号分隔查询信息，剩余内容按目标操作解析：

```text
NONE,N,SW;target_id,operation,phase,result_code;original_data
```

活动执行单元的 result_code=NONE；original_data 提供当前结果快照。原语按其结果形状提供已知字段，PAR 按组结果形状提供各成员快照。查询成功不代表运动完成。

## 状态版本与事件

资源在受理导致状态变化、操作结束、参考变化或可信度失效时递增版本。platform_version 汇总 X、Y、Z。全局 state_version 在资源、模式、连接有效性或故障变化时递增。只读查询、正常保活续期与年龄计算不递增版本。

PAR 的全体版本检查与资源预留在一个调度步骤完成，不能先启动一个成员再校验另一个。版本不可在同一 boot 内回绕复用。

E STATE 使用 id=0，data 为 `state_version,mode,active_id,active_count,fault_code`。E ERROR 使用 id=0，data 为 `reason,state_version`。MEMBER 事件使用所属 PAR 的 id。事件不替代终态查询，错误事件限流。

## 中断与结果保留

ABORT 校验 boot 与 target_id，关闭后续普通受理，优先在完整 UART 帧边界请求两块板停止。现有停止证据只有全通道帧，不承诺单成员停止。

ABORT 自身应答与目标 R 分别使用各自 id。停止请求已发出不等于停止已确认。停止已确认但执行量未知时，目标可为 ABORTED、effect=U；停止未确认时为 UNKNOWN。阀 PWM 保持原输出。

目标已经结束时返回已结束事实，不把成功成员改成中断，也不停止编号不匹配的新执行单元。中断竞争不恢复已撤销的实验节点。

Pico 在 RAM 中只保留当前普通执行单元、最近普通终态及最近控制请求，不建立多项历史请求索引。当前组的成员快照属于同一记录，不另占全局请求条目。

相同 boot、id 且内容相同的保留请求返回已有状态，不重复执行。相同键不同内容返回 ID_CONFLICT。高水位以内且记录已覆盖的请求返回 RESULT_EXPIRED 或 STALE_ID，不重新执行。CRC16 不能用于判断内容相同。

RESULT 只能查询仍保留的当前或最近普通执行单元。查询与 PING 不覆盖普通终态。存在未解决故障时，该单元结果固定保留，PROBE 等诊断不能覆盖；人工恢复后才可由新普通终态替换。

跨 Pico 重启不承诺结果缓存或去重；找不到结果不能证明操作未发生。

## 错误与实现边界

```text
BAD_FRAME BAD_CRC FRAME_TOO_LONG VERSION_UNSUPPORTED BAD_ARGUMENT
BOOT_MISMATCH HEARTBEAT_EXPIRED STALE_ID ID_CONFLICT RESULT_EXPIRED
BUSY NOT_ARMED NOT_REFERENCED STALE_STATE PROFILE_MISMATCH
RANGE_VIOLATION INTERLOCK UNSUPPORTED RESOURCE_CONFLICT TARGET_MISMATCH
BOARD_TIMEOUT BOARD_PROTOCOL BOARD_FAULT EXECUTION_TIMEOUT STOP_UNCONFIRMED
```

UART 可能已发送后出现错误，必须按失败或未知结果处理，不返回无影响拒绝。一个成员异常不能被另一个成员成功掩盖。

以下只展示校验前正文，数值仅解释字段：

```text
LW1|Q|0|0|HELLO|new_challenge
LW1|Q|0123456789ABCDEF|12|PAR|2;MXY,1000,0,500,500,7,5000;PMOVE,WATER,2000,1200,4,0,5000
LW1|A|0123456789ABCDEF|12|ACCEPTED|-
LW1|Q|0123456789ABCDEF|13|ABORT|12
```

最大帧长、challenge 长度、队列上限、保活与执行超时仍需目标板验证。控制板忙时查询、跨板并发、独立完成判断及停止行为未通过验证前，PAR_MOVE_WATER 保持关闭。协议变化先替换规格并提交，再编写代码。

握手、正常执行及故障处置的交互顺序见[命令执行时序图](<H:/llw_mcp-main/docs/spec/pico-execution-sequences.md>)。图中设备完成反馈代表待验证的驱动契约，不表示已有实机验收结果。
