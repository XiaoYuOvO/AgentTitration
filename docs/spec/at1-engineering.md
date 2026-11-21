# AT1 类型与模拟配置

## 范围

本规格固定共享服务和固件共同使用的资源与类型映射。帧字段、状态和停止规则继续遵守[AT1](<pico-protocol.md>)与[停止契约](<at1-control.md>)。模拟参数只用于 M1 软件验收。

## 资源与数字

| 类型 | 值 |
|---|---|
| Board | B1、B2 |
| Pump | SYRINGE、WATER、UV |
| StateResource | SYSTEM、PLATFORM、X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK、VALVE |
| ReferenceResource | X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK |
| CapabilityResource | PLATFORM、X、Y、Z、SYRINGE、WATER、UV、CAMERA、RACK、VALVE、PAR_MOVE_WATER、PAR_SYRINGE_WATER |

REF 接受单资源参考，不接受 SYSTEM、PLATFORM、VALVE 或板名。资源名存在但当前能力未开放时返回 UNSUPPORTED；参数集合无效时返回 BAD_ARGUMENT。HOME 的组来自设备配置，M1 模拟配置的组集合为空，HOME 返回 UNSUPPORTED。准备流程使用明确的模拟参考或人工 REF。

Pico 状态版本和资源版本初始为 1，协议取值范围为 1 至 2147483647。`profile_version` 使用相同范围，由已加载配置确定。

实机版本达到上限时保持该值，以 `VERSION_EXHAUSTED` 拒绝新普通运动和管理变更，并报告状态告警。`SYNC`、`PING`、必要核对与停止继续可用，已受理的有限单元和停止事务按原期限推进。现场处置完成后，在新的 Pico 运行边界初始化版本。协议编号采用[独立耗尽规则](<pico-protocol.md#连续编号与协议登记>)。软件模拟覆盖从初始版本开始的常规运行、运动和停止状态转换。

发送器输出规范十进制整数。接收器接受可解析的前导零与负零，并按整数值规范化后比较同编号内容。无符号字段不接受负号，包含负零。超出字段范围按业务字段错误处理。请求编号词法损坏按登记前协议错误处理。

PAR 的参数使用 2 成员元组。允许的类型为 `[MXY,PMOVE WATER]` 与 `[PMOVE SYRINGE,PMOVE WATER]`，成员下标保持 0、1。MXY 占用 X/Y，并依赖 Z 安全条件。注射泵依赖阀输出版本。板级停止的影响范围单独保存。

## 结果与嵌套包装

JSON 终态包含 operation、result_code、reason、effect、basis 和逐操作 payload。R 本身没有操作名，解析时使用原请求。REJECTED 仅包含拒绝头。

- RESULT 保存 target_id、operation、phase、result_code 和 original_data。
- HALT 目标为 0 时，目标操作、阶段和结果均为 NONE，target_data 为 null；线上保持 `-`。
- ABORT 保留 requested_steps、executed_steps、resource_version、两板停止状态和目标结果。
- PAR 的成员未终结时 result_code 为 NONE；未启动即终止时为 NOT_STARTED、effect=N。
- MEMBER 的阶段为 PENDING、RUNNING、HALTING、TERMINAL；顶层 R 不接受 NOT_STARTED。
- 允许未知的数值从 `?` 转为 null，其余字段保留各自枚举。

RESULT、控制结果和 PAR 的嵌套数据按操作逐层解析。字段游标消费完整目标结果，不能按全局分号位置拆平。保留范围继续采用普通单元和停止控制缓存规则。

以下为模拟契约样例的结果语义。reason 是可扩展标识，由当前实现固定。

| 场景 | 控制结果 | 原目标结果 |
|---|---|---|
| HALT，两板停止确认 | OK，reason=NONE，effect=F，basis=BOARD | 按原目标证据分别为 HALTED、FAILED 或 UNKNOWN |
| 无活动 HALT，两板停止确认 | 同上，目标 0，目标结果 NONE | 不产生普通目标结果 |
| ABORT，确认量大于 0 且小于请求量 | OK，reason=NONE，effect=F，basis=BOARD | ABORTED，reason=NONE，effect=P，basis=BOARD |
| ABORT，已知执行量为 0 | OK，reason=NONE，effect=F，basis=BOARD | ABORTED，reason=NONE，effect=N，basis=BOARD |
| ABORT，目标已自然完成 | OK，reason=ALREADY_TERMINAL，effect=N，basis=SW | 保留原 OK/F 终态，不再发送停止 |
| ABORT 被 HALT 升级，影响明确 | FAILED，reason=HALT_INTERVENED，effect=N 或 P，依据已确认反馈为 BOARD | 保存最终故障停止结果，不能自动继续 |
| ABORT 被 HALT 升级，停止或计数未知 | UNKNOWN，reason=HALT_INTERVENED，effect=U，basis=UNKNOWN | 保留已确认事实和未知影响，继续核对 |

未发送过停止的板保持 NOT_SENT。停止明确时为 CONFIRMED；无法确认时为 UNKNOWN。自然完成不把未发送的停止伪装为已确认。HALT 的 F 只表达停止控制目标完成，不证明原执行量或参考有效。

以下字段串省略 CRC，每条 R 之前均已有对应 A。原段 41 请求 -1000 脉冲、确认执行 -400 脉冲，控制 42 为 ABORT。

```text
AT1|R|41|ABORTED|NONE,P,BOARD,7,-1000,-1000,-400
AT1|R|42|OK|NONE,F,BOARD,41,12,IDLE,SYRINGE,7,NOT_SENT,CONFIRMED,-1000,-400,TERMINAL,ABORTED;NONE,P,BOARD,7,-1000,-1000,-400
AT1|R|43|OK|NONE,F,BOARD,0,13,HOLD,CONFIRMED,CONFIRMED,NONE,NONE,NONE;-
```

PAR 51 的水泵成员已成功，注射泵成员被 HALT 52 中断。RESULT 53 查询控制结果，保留完整嵌套数据。

```text
AT1|R|51|HALTED|NONE,P,BOARD;2;0,PMOVE,TERMINAL,HALTED,NONE,P,BOARD,7,-1000,-1000,-400;1,PMOVE,TERMINAL,OK,NONE,F,BOARD,9,2000,2000,2000
AT1|R|52|OK|NONE,F,BOARD,51,14,HOLD,CONFIRMED,CONFIRMED,PAR,TERMINAL,HALTED;NONE,P,BOARD;2;0,PMOVE,TERMINAL,HALTED,NONE,P,BOARD,7,-1000,-1000,-400;1,PMOVE,TERMINAL,OK,NONE,F,BOARD,9,2000,2000,2000
AT1|R|53|OK|NONE,N,SW;52,HALT,TERMINAL,OK;NONE,F,BOARD,51,14,HOLD,CONFIRMED,CONFIRMED,PAR,TERMINAL,HALTED;NONE,P,BOARD;2;0,PMOVE,TERMINAL,HALTED,NONE,P,BOARD,7,-1000,-1000,-400;1,PMOVE,TERMINAL,OK,NONE,F,BOARD,9,2000,2000,2000
```

CAPS 依表中 CapabilityResource 顺序分页，每页 1 条，末页 next_page=-1。不适用数值使用 `?`。结构上限和组合能力分别表达。

CAPS 结果解析保留 page 与 next_page，不以当前模拟页数收窄通用接收器。page 为非负安全整数，next_page 为 -1 或非负安全整数。min_position、max_position 为可未知 signed32；max_delta、min_speed、max_speed 为可未知非负安全整数。布尔字段仅接受 0 或 1，JSON 使用 boolean。结果头沿用普通结果约束，REJECTED 仍只有拒绝头。

解析器保留资源、单位、独立能力位及 verified，不从资源名推断其余字段。请求页匹配、分页循环、最小最大关系和能力准入由发送器及应用校验。模拟 verified 不建立实机能力依据。

STATE 解析必须使用原请求的 resource，不能按返回字段数量猜测分支。新增接收完整 NativeCommand 的结果入口；原仅接收 operation 的入口继续支持已有解析，STATE 非拒绝结果缺少资源上下文时报告 UNSUPPORTED_OPERATION。统一 REJECTED 保持拒绝头，无需追加资源字段。

STATE 三类 payload 字段顺序沿用[线协议](<pico-protocol.md#结果字段>)。版本为正 signed32 上界整数，请求编号为 0–2147483647。SYSTEM 的 active_count 为非负安全整数，heartbeat_remaining_ms 为非负安全整数。active_id=0 时，active_operation 必须为 NONE 且 active_count=0；活动编号非 0 时，操作不能为 NONE，计数必须为正。active_control_id 与 active_control_operation=NONE 同时表示无控制请求。其他活动计数与操作关系由发送器核对。

PLATFORM 的估计步数、单资源的 estimated_steps 和 board_steps 为可未知 signed32。output_us 为可未知非负安全整数；age_ms 为非负安全整数。布尔只接受 0/1。枚举按现有类型，fault_code 为可扩展协议标识。UNKNOWN/U 仍保留已知字段。解析不把查询成功、busy=false、z_safe 或 armed 单独当作资源可执行与实机已验证的证明。

## 模拟配置

模拟 profile 使用独立身份与明确的模拟标记。服务公开 device_mode=simulated、hardware_verified=false。模拟 CAPS 的 verified 只属于该模拟连接，不能写入真实资源验证依据。

| 参数 | M1 模拟值 |
|---|---:|
| max_frame_bytes，含行结束符 | 4096 字节 |
| RX 缓冲 | 8192 字节 |
| TX 队列 | 64 帧且不超过 32768 字节 |
| 每调度步 RX/TX 预算 | 各 512 字节 |
| 登记确认等待 | 250 ms |
| SYNC 等待 | 1000 ms |
| 板级事务等待 | 500 ms |
| 停止等待 | 1000 ms |
| 输出堵塞期限 | 1000 ms |
| PING 间隔 | 500 ms |
| 保活窗口 | 3000 ms |
| 最大普通操作期限 | 60000 ms |
| 普通模拟运动时长 | 100 ms |
| 长段竞争样例时长 | 1000 ms |
| B1/B2 停止反馈延迟 | 20/30 ms |
| 普通未发送描述 | 128 条 |
| 控制待选描述 | 16 条 |
| 诊断待选描述 | 16 条 |
| 停止预留编号 | 1024 个 |

编号剩余不超过预留量时拒绝新运动和非必要诊断，只保留保活、核对与停止。模拟预留量用于覆盖确认等待、同步与停止场景，实机阈值仍需按实测最坏等待计算。

challenge 使用 16 字节随机量，编码为 32 字符小写十六进制。每次握手生成新值，测试可注入唯一值序列。握手超时后废弃原值。

模拟初值为接收编号 0、通信 UNSYNCED、运动模式 UNARMED、运动许可关闭。板模型明确静止。参考提供 MANUAL 与 NONE 两组夹具。阀输出初值为 null。

| 模拟资源 | 位置范围与原始速度 |
|---|---|
| X、Y、Z、CAMERA、RACK | -1000000 至 1000000 脉冲；单次绝对值不超过 1000000 |
| SYRINGE | 0 至 200000 脉冲；单次绝对值不超过 200000 |
| WATER、UV | -1000000000 至 1000000000 脉冲；单次绝对值不超过 1000000 |
| 全部运动资源 | speed_raw 为 1 至 10000；零脉冲仍检查业务门禁 |
| VALVE | 500 至 2500 µs；模拟取液 500 µs、排液 1500 µs |

模拟 Z 安全高度为 0 脉冲。初始参考夹具与布局必须满足安全高度条件。注射泵正方向取液、负方向排液；取排阀输出由模拟配置明确绑定。真实候选 PWM 仍由[配置规格](<../../shared-service/docs/spec/configuration.md>)维护。

模拟控制板按配置运行时长生成有符号计数，counter_source=COMMAND。speed_raw 不解释为脉冲每秒。Pico 状态机和控制板状态机分别推进，覆盖 Pico 复位后控制板仍运行。

故障计划可按方向、操作、帧类型、成员和触发次数定位。覆盖拆粘帧、CRC 损坏、A/R 丢失、输出堵塞、断连、复位、停止未知、计数未知与第二成员启动失败。随机扰动保存 seed。

真实配置中未实测的行程、期限、HOME 组与停止计数能力保持未验证。真实装配不得回退到模拟 profile。实机能力开放遵守[前置条件](<pico-protocol.md#实机开放前置条件>)。
