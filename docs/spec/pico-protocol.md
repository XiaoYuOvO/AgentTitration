# Pico 主机协议 LW1

## 范围与兼容

LW1 是共享设备服务与重写后的 Pico 之间的版本化紧凑文本协议。LW1 不兼容旧主机的 GRIP、TC、RE、PZ 或 END。MCP 工具和动作数组由服务器适配，不直接发送到 Pico。

职责与状态机见[Pico 固件架构](<H:/llw_mcp-main/docs/spec/pico-firmware.md>)。Pico 到两块电机板的协议独立适配，依据见[外围硬件资源与接口](<H:/llw_mcp-main/docs/spec/peripheral-hardware.md>)。

## 帧与类型

每条消息为一行，格式如下：

```text
LW1|kind|boot|session|id|code|data*CRC16\n
```

| 字段 | 约束 |
|---|---|
| `LW1` | 主版本标识，严格匹配 |
| `kind` | `Q` 请求、`A` 受理、`R` 结果、`E` 状态事件 |
| `boot` | 本次 Pico 启动标识，16 位十六进制；仅初始 HELLO 使用 `0` |
| `session` | 当前控制会话标识，16 位十六进制；会话建立前使用 `0` |
| `id` | 请求关联整数，范围 `1..2147483647`；无请求归属的事件用 `0` |
| `code` | 请求操作或结果代码，使用大写 ASCII 标识 |
| `data` | 按操作定义的逗号分隔字段；无参数使用 `-` |
| `CRC16` | 四位大写十六进制校验 |

线上字段限定为 ASCII 子集，采用 UTF-8 编码。标识只允许字母、数字、点、下划线和连字符。字段不含空白、换行、逗号、管道符或星号。参数中的逗号只作为固定位置分隔符，无任意字符串转义。

请求的整数使用十进制，无加号、小数或指数。脉冲为有符号 32 位整数，速度为非负整数原始字段。设备配置可施加更严格范围，不能将格式范围当作机械许可。自由文本处置说明由主机保存，不放入 Pico 参数。

发送器以 LF 结束消息。接收器允许 LF 前的一个 CR，其余控制字符拒绝。校验字节段为帧首 `L` 至 `data` 末字节的闭区间。

CRC 使用 CRC-16/CCITT-FALSE：多项式 `0x1021`，初值 `0xFFFF`，不反射，结果不异或。标准向量 `123456789` 的结果为 `29B1`。LW1 的 CRC 与电机板的字节和校验不同。

接收器维护有界增量缓冲，不用阻塞式 `readline()` 等待整行。超长、截断或校验失败的帧不得执行；丢弃到明确行界后再解析。无法信任关联字段时，只返回不关联请求的错误事件。

最大帧长、参数数量、结果缓存和发送队列上限为硬件配置的有限值。首个实现提交前需固定数值，并在目标板验证堆内存和主机断线时的输出行为。

## 会话与启动标识

`HELLO` 不移动设备，返回固件版本、当前启动标识、硬件配置版本和协议能力。固定芯片 ID 不能当作启动标识；每次重启必须改变 `boot`。

`OPEN` 在已有启动标识下建立唯一控制会话。已有有效持有者时拒绝第二个会话。取得会话不自动使能、运动、设置 PWM 或解除故障。

主机保活使用 `PING`。只有当前会话的新编号保活续期，重复消息不能无期限续约。保活恢复不能解除已经锁定的状态。

主机重连可查询原操作，但所有新运动使用当前有效会话。旧会话即使出现在未消费的串口字节中也不能继续发起运动。有效会话仅区分串口控制周期，不替代上位机 HTTP 用途令牌。

## 请求受理与结果

普通操作校验通过后先返回 `A`，之后返回一个终态 `R`。只读查询直接返回 `R`。`A` 只表示受理，不证明 UART 已发送或硬件已完成。

`R` 的 `code` 使用：

| 代码 | 含义 |
|---|---|
| `OK` | 请求定义的操作完成，证据见结果字段 |
| `REJECTED` | 在设备副作用发生前拒绝请求 |
| `FAILED` | 已受理操作失败，执行影响需另看字段 |
| `ABORTED` | 已中断，不表示完整执行 |
| `UNKNOWN` | 无法确认操作影响或停止状态 |

结果 `data` 的前三项统一为：

```text
reason,effect,basis[,operation_payload...]
```

`reason` 使用稳定错误码，无错误为 `NONE`。`effect` 为 `N` 无设备影响、`F` 请求定义的步骤完成、`P` 已知部分执行、`U` 影响不确定。

`basis` 为 `SW` 软件状态、`BOARD` 已验证控制板反馈、`OPERATOR` 人工参考、`OUTPUT` 输出已应用或 `UNKNOWN`。控制板反馈和输出已应用都不等于外部传感器实测。

运动结果后续字段提供资源版本、请求脉冲、完整下发量和可取得的控制板计数。未知值用 `?`，不能以 `0` 代替。每个结果必须遵守该操作的固定字段数。

`VALVE` 的完成只表示配置的输出已应用且稳定等待结束。未装到位传感器时，结果不能命名为机械阀位已确认。

## 控制与查询命令

下表列出首版命令及参数顺序。名称是 LW1 操作码。

| 操作码 | `data` 参数 | 行为 |
|---|---|---|
| `HELLO` | `-` | 返回版本、启动标识和运行能力 |
| `OPEN` | `client_nonce` | 建立控制会话，返回会话标识与保活要求 |
| `PING` | `-` | 有效会话保活，不发电机板命令 |
| `CAPS` | `page` | 分页查询能力、验证状态及范围 |
| `STATE` | `resource` | 查询缓存状态、版本、来源和数据年龄 |
| `RESULT` | `target_session,target_id` | 查询当前启动内的请求结果 |
| `ARM` | `state_version,profile_version` | 申请逻辑运动许可，不发送使能命令 |
| `DISARM` | `state_version` | 空闲时解除许可；运动中不隐式中断 |
| `CLOSE` | `state_version` | 空闲时解除许可并释放会话；终态应答关联原会话 |
| `REF` | `resource,position_steps,resource_version` | 空闲且已人工校对时建立参考，不发送运动 |
| `RECOVER` | `state_version,profile_version` | 人工处置后清除可解除锁定，保持未授权运动 |
| `ABORT` | `target_session,target_id` | 请求中断当前操作，关闭后续运动入口 |

`HELLO` 使用未知启动标识和会话 `0`。`OPEN` 使用已取得的启动标识和会话 `0`。其余操作必须匹配当前 `boot`，并按控制权要求验证会话。

新会话接管前，旧租约必须已失效或已显式释放。存在活动操作时，不因会话变更取消其状态记录；连接失效策略仍适用。`ABORT` 可关联上一会话留下的活动操作，不中断别的目标。

`STATE` 返回软件快照，不暗示刚刚完成硬件查询。显式 `PROBE` 通过总线仲裁器有界查询控制板状态与计数，不使能或运动。`PROBE` 可在未授权运动时建立板级准备依据。当前普通活动槽占用时仍返回 BUSY。

人工处置说明、执行者与用户授权记录保存在共享服务。`REF` 和 `RECOVER` 不能由普通实验自动调用。控制板仍运行、停止未确认或配置不匹配时，不能直接通过 `RECOVER` 解除锁定。

## 普通设备命令

普通命令共享一个活动槽。槽被占用时，第二个普通请求返回 `BUSY`，不在 Pico 排队。共享服务仍按 FIFO 等待该槽。

| 操作码 | `data` 参数 | 约束 |
|---|---|---|
| `PROBE` | `board,timeout_ms` | 显式查询控制板状态与累计计数，不要求运动许可 |
| `ENABLE` | `board` | 显式使能已验证的板，不建立位置参考 |
| `STOP` | `-` | 顺序停止两块板，保持 PWM，不具备旁路语义 |
| `HOME` | `group,speed_raw,timeout_ms` | 只开放已验证的专用回零组，不隐式排液或清零其他资源 |
| `MXY` | `dx,dy,sx,sy,platform_version,timeout_ms` | 双 X 固定联动，Y 同帧协调；需满足 Z 条件 |
| `MZ` | `dz,speed_raw,z_version,timeout_ms` | 有界相对 Z 运动 |
| `PMOVE` | `pump,delta_steps,speed_raw,pump_version,valve_version,timeout_ms` | 指定一个泵，校验范围和适用阀状态 |
| `CMOVE` | `delta_steps,speed_raw,camera_version,timeout_ms` | 有界相机滑台相对运动 |
| `RMOVE` | `delta_steps,speed_raw,rack_version,timeout_ms` | 有界试管架相对运动，不封装往返振荡 |
| `VALVE` | `pulse_width_us,settle_ms,valve_version` | PWM 50 Hz，脉宽与等待受配置限制 |

`board` 为 `B1` 或 `B2`。`pump` 为 `SYRINGE`、`WATER` 或 `UV`。资源标识还包括 `PLATFORM`、`Z`、`CAMERA`、`RACK` 和 `VALVE`。不提供左右 X 独立运动资源。

`HOME` 组与具体传感器条件需经实机确认，不能从旧 RE 的全部副作用推导。无已验证回零能力时返回 `UNSUPPORTED`，使用显式人工参考方案。

`MXY` 的 `dx` 同时映射到两路 X，通道符号和约束由固定配置决定，不由请求分别指定。请求不因越界而自动改成回零、截断或夹紧数值。

对无阀依赖的泵，`valve_version` 使用 `0`。注射泵必须匹配当前有效阀输出状态。阀状态仍是已应用输出的依据，不是已经确认接管的依据。

零脉冲请求是无运动结果，不向控制板发送零运动帧。非零脉冲必须匹配速度、参考、行程和资源版本。任何超时参数都不能取消固件自身的最大执行上限。

`ENABLE` 和顺序 `STOP` 可作为显式准备操作；使能不赋予运动许可。运动类命令及 `VALVE` 需要有效许可，`HOME` 不要求事先已有位置参考。

## 附加结果字段

`R` 先包含统一的 `reason,effect,basis`，再按下表追加字段。空值使用 `?`。业务拒绝时可只返回统一三项；受理后的终态必须保留该操作的附加字段位置。

| 操作 | 附加字段顺序 |
|---|---|
| `HELLO` | `firmware_version,profile_version,state_version,mode,max_frame_bytes,result_capacity,lease_ms,max_operation_ms` |
| `OPEN` | `state_version,mode,lease_ms`，新会话标识放在信封 session 中 |
| `PING` | `state_version,lease_remaining_ms` |
| `ARM`、`DISARM`、`CLOSE`、`RECOVER` | `state_version,mode` |
| `PROBE` | `state_version,board,run_state,counter_source,count0,count1,count2,count3,count4`，板 1 的 count4 使用 `?` |
| `REF` | `resource_version,ref_kind,reference_steps` |
| `ENABLE` | `state_version,board,enable_status` |
| `STOP` | `state_version,b1_stop_state,b2_stop_state` |
| `MXY` | `platform_version,dx_requested,dy_requested,dx_sent,dy_sent,xl_board_delta,xr_board_delta,y_board_delta` |
| `MZ`、`PMOVE`、`CMOVE`、`RMOVE` | `resource_version,requested_steps,sent_steps,board_delta` |
| `VALVE` | `valve_version,applied_us,settle_elapsed_ms` |
| `HOME` | `platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est` |
| `ABORT` | `target_session,target_id,state_version,b1_stop_state,b2_stop_state,target_phase` |

`OPEN` 返回的 session 与请求中的 `0` 不同，使用启动标识和请求 id 关联。当前会话保留该 OPEN 的请求内容；同编号同内容返回同一会话，不重复创建。

`sent_steps` 仅表示完整下发帧中的请求脉冲。`board_delta` 只在计数语义与差值依据已验证时提供，不能作为真实液量。停止状态为 `NOT_SENT`、`SENT`、`CONFIRMED` 或 `UNKNOWN`；`CONFIRMED` 需要已验证的控制板完成规则。

`ref_kind` 为 `NONE`、`HOME`、`MANUAL` 或 `UNKNOWN`。预计位置始终使用 `*_est`，不命名为 measured。

查询结果采用以下固定形状：

| 查询 | 附加字段 |
|---|---|
| `CAPS` | `page,next_page,resource,unit,can_move,can_home,ref_required,min_position,max_position,max_delta,min_speed,max_speed,verified` |
| `STATE SYSTEM` | `state_version,mode,armed,link,active_session,active_id,lease_remaining_ms,fault_code` |
| `STATE PLATFORM` | `state_version,platform_version,x_ref,x_est,y_ref,y_est,z_ref,z_est,z_safe` |
| `STATE` 单资源 | `state_version,resource_version,ref_kind,estimated_steps,board_steps,board_source,output_us,busy,age_ms,fault_code` |
| `RESULT` | `target_session,target_id,operation,phase,result_code,reason,effect,basis,payload_count[,operation_payload...]` |

`STATE` 可查询逻辑 X、Y、Z、三个泵、相机、试管架和阀。左右 X 不作为独立运动资源；平台查询可返回两路计数差异导致的故障。

`unit` 为 `STEP`、`US` 或 `NONE`。范围字段按该单位解释。末页 `next_page=-1`，没有数据或能力时明确返回，不输出超长整表。

`board_source` 为 `COMMAND`、`ENCODER` 或 `UNKNOWN`。只有明确证实编码器来源才可标为 `ENCODER`。阀的脉冲位置与控制板计数使用 `?`，`output_us` 表达已应用输出。

`RESULT` 的 `operation_payload` 与原终态的附加字段相同。活动请求的 `result_code=NONE`，不以查询成功表示运动已完成。结果过期则返回 `RESULT_EXPIRED`。

`phase` 使用 `ACCEPTED`、`RUNNING`、`ABORTING` 或 `TERMINAL`。`link` 使用 `NONE`、`VALID` 或 `EXPIRED`。`enable_status` 使用 `CONFIRMED` 或 `UNKNOWN`。`run_state` 使用 `IDLE`、`RUNNING`、`FAULT` 或 `UNKNOWN`。`counter_source` 与 board_source 使用相同枚举。布尔字段使用 `0` 或 `1`，故障码无故障时为 `NONE`。

事件 `E` 的 code 使用 `STATE` 时，data 为 `state_version,mode,active_session,active_id,fault_code`。code 为 `ERROR` 时，data 为 `reason,state_version`。坏帧错误事件需要限流，不能挤占终态结果。状态事件不代替完整终态查询；丢失或重连后重新取得状态。

资源版本在操作受理导致资源状态变化、操作结束、参考变化或可信度失效时递增。`platform_version` 汇总 X、Y、Z 的变化。全局 `state_version` 在资源、模式、会话或故障状态变化时递增。只读查询、保活续期与年龄计算不递增版本。

版本检查与受理在一个调度步骤内完成。版本不能在同一 boot 内回绕复用。零脉冲无状态变化时不递增资源版本；终态返回当前有效版本。

## 中断契约

`ABORT` 不受普通活动槽排队限制，但仍需验证启动、会话和目标关联。收到后关闭新的普通运动，优先在 UART 帧边界请求两块板停止。

中断请求本身的应答，与目标操作的终态分别关联。`ABORT` 已受理或停止帧已经下发，都不能替代目标操作的停止确认。

有停止确认但无法取得已执行量时，目标结果可为 `ABORTED`，同时 `effect=U`。无法确认停止时使用 `UNKNOWN`，保持故障锁定。部分计数只能报告有证据的值，不能补齐为请求量。

目标已经完成时返回相应已完成事实，不把原操作改为中断。主机已撤销的后续实验节点仍保持撤销，不能因这个竞争结果自动恢复实验。

## 重复请求与缓存

Pico 的请求缓存与 HTTP 的请求去重独立。前者保护当前启动和会话中的设备请求，后者保护当前共享服务进程中的应用调用。

执行截止时间从第一次受理开始计算。重复请求、结果查询和重连不延长该截止时间。

普通操作与修改设备状态的请求使用严格递增编号。键为 `boot,session,id`。缓存保存规范化字段，不能仅用 CRC16 判断请求内容相同。

- 同键同内容返回原受理或终态，不重复下发电机板帧。
- 同键不同内容返回 `ID_CONFLICT`。
- 当前操作在结束前不能从缓存淘汰。
- 旧编号低于受理高水位但结果已淘汰时，返回 `RESULT_EXPIRED`，不重新执行。
- 旧启动或非当前控制会话不能以新请求方式重放运动。

只读请求和 PING 的处理不淘汰当前操作，也不改变运动受理高水位。所有关联编号由主机统一生成，不在同一会话内复用。编号用尽前，在空闲状态建立新会话。

结果缓存仅在 RAM 中有界保存，不跨 Pico 重启提供恰好一次保证。启动标识变化后，主机使用持久化记录和人工核对处理原在途操作。

## 错误码与拒绝边界

首版至少定义：

```text
BAD_FRAME BAD_CRC FRAME_TOO_LONG VERSION_UNSUPPORTED BAD_ARGUMENT
BOOT_MISMATCH SESSION_MISMATCH SESSION_HELD LEASE_EXPIRED
BUSY NOT_ARMED NOT_REFERENCED STALE_STATE PROFILE_MISMATCH
RANGE_VIOLATION INTERLOCK UNSUPPORTED ID_CONFLICT RESULT_EXPIRED
BOARD_TIMEOUT BOARD_PROTOCOL BOARD_FAULT EXECUTION_TIMEOUT STOP_UNCONFIRMED
```

拒绝只用于有依据确认尚未产生该请求的设备副作用。UART 已可能发送后发生错误，必须用失败、部分执行或未知结果，不能继续返回无影响拒绝。

坏帧不消耗普通活动槽。请求格式有效但业务被拒绝的结果也要遵守编号规则，调用方不能换参数复用相同编号。

## 帧正文示例

以下只展示校验前的正文。发送器计算 CRC16、追加星号与四位校验，再追加 LF：

```text
LW1|Q|0|0|1|HELLO|-
LW1|Q|0123456789ABCDEF|0|2|OPEN|host_a
LW1|Q|0123456789ABCDEF|AABBCCDDEEFF0011|3|STATE|SYRINGE
LW1|Q|0123456789ABCDEF|AABBCCDDEEFF0011|4|PMOVE|SYRINGE,1200,4000,7,3,5000
LW1|A|0123456789ABCDEF|AABBCCDDEEFF0011|4|ACCEPTED|-
LW1|R|0123456789ABCDEF|AABBCCDDEEFF0011|4|UNKNOWN|BOARD_TIMEOUT,U,UNKNOWN,8,1200,1200,?
```

示例的脉冲、速度、版本与超时仅解释字段，不构成可直接用于实机的允许值。UNKNOWN 示例明确没有宣称 1200 脉冲全部执行。

## 实现前需固定的字段

本规格确定首版信封、请求参数、附加结果、状态版本及错误语义。未知硬件值用明确状态表示，不能靠缺省常量补齐。硬件配置字段和操作允许矩阵需在编解码开发前固定。

帧长、缓存容量、保活期限、设备超时、板级状态枚举与实际回零组仍需目标板和控制板证据。协议版本或字段改变时，先替换规格并提交，不能在解析器中靠猜测兼容。
