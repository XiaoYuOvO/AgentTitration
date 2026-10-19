# 共享服务与 Pico 命令执行时序

## 范围与读图约定

共享服务独占 Pico 连接，保留 boot 与请求 id。HELLO 增加一次性新鲜校验值和有序输出边界。普通执行单元默认串行，显式 PAR 组内可并发。

需求见[固件重写目标](<H:/llw_mcp-main/docs/intent/002-pico-firmware-rewrite.md>)。线上字段以[LW1 协议](<H:/llw_mcp-main/docs/spec/pico-protocol.md>)为准；[任务生命周期](<H:/llw_mcp-main/docs/spec/task-lifecycle.md>)和[持久化规格](<H:/llw_mcp-main/docs/spec/persistence.md>)规定任务与落盘边界。

- `B` 表示当前 Pico 启动标识，`n` 表示一个普通请求编号。
- `c` 表示本次握手的新鲜校验值，只在 HELLO 中使用。
- `A` 是受理，`R` 是请求终态或查询结果，`E` 是状态或成员事件。
- 帧标签省略 CRC、固定字段和完整参数。括号用于解释，不是新增线上语法。
- “日志刷盘成功”表示关键记录已完成文件同步。
- “设备完成反馈”表示驱动按已验证规则确认完成，不等于实测位移或液量。
- 图中的顺序是目标契约，跨复位缓冲、控制板应答与停止行为仍需实机验证。

## 场景索引

| 图号 | 场景 | 决定后续执行的条件 |
|---|---|---|
| 1 | 整体流程 | 握手、准备、执行与故障处置分开 |
| 2 | 启动与握手 | 本次 challenge 匹配后才同步编号和状态 |
| 3 | 单条原语正常执行 | R 成功且结果已刷盘才推进 |
| 4 | 显式并行组 | 全体成员成功且组结果已刷盘才推进 |
| 5 | 校验拒绝、坏帧与重复请求 | 拒绝无副作用，损坏帧不触发设备 |
| 6 | 普通暂停与取消 | 等待整个在途单元结束 |
| 7 | 主动中断或视觉失联 | 请求停止全组，分别确认目标结果 |
| 8 | 成员启动失败或执行超时 | 停止全组，保留每个成员事实 |
| 9 | 服务等待应答超时 | 不重发运动，查询只用于核对 |
| 10 | 服务与 Pico 连接失效 | 当前有限单元可完成，随后 HOLD |
| 11 | Pico 重启与握手中再次复位 | 新 boot 拒绝旧请求，重新核对现场 |
| 12 | 共享服务重启 | 原任务 interrupted，不从设备结果续跑 |
| 13 | 持久化失败 | 停止新动作，结果不能只保存在内存 |
| 14 | 人工恢复 | 核对、设备解锁与任务恢复分别处理 |

## 图 1：整体流程

```mermaid
flowchart TD
    A[服务取得串口独占权] --> B[关闭普通发送入口并冻结旧回调]
    B --> C[发送 HELLO 携带新鲜校验值]
    C --> D{收到本次匹配回复}
    D -->|否或超时| E[保持关闭 再握手使用新校验值]
    E --> C
    D -->|是| F[确认 boot 同步编号 状态和保留结果]
    F --> G{存在在途操作 故障或未知结果}
    G -->|是| H[保持锁定 核对在途结果与现场]
    H --> I[人工处置与重新准备]
    G -->|否| J[显式准备与 ARM]
    I --> J
    J --> K[校验单条原语或显式并行组]
    K --> L[完整发送意图刷盘]
    L --> M{刷盘成功且发送边界允许}
    M -->|否| N[停止新动作 保留记录]
    M -->|是| O[发送一次请求 等待终态]
    O --> P{全部成员成功且结果刷盘}
    P -->|是| Q{有暂停或取消请求}
    Q -->|无| K
    Q -->|有| R[进入 paused 或 cancelled]
    P -->|执行故障 中断 超时或未知| S[暂停并锁定 不补跑成员]
    S --> H
```

正常完成后的普通暂停可从下一未发送单元继续。发生故障、执行中断或结果未知的原任务不能原位续跑。

## 图 2：启动、发现屏障与显式准备

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant T as 有序输出器与主机接收流
    participant M as 电机控制板
    Note over P,M: Pico 启动仅初始化通信，UNARMED，无自动运动或阀位输出
    S->>S: 取得串口独占权，关闭普通发送，冻结旧回调
    S->>P: HELLO，boot=0，id=0，challenge=c
    P->>P: 在调度边界取得发现快照
    P->>T: 将回复排在此前已入队帧之后
    T-->>S: 旧事件或旧 HELLO 回复
    S->>S: 隔离旧回调，忽略不匹配的发现回复
    T-->>S: HELLO 回复，回显 c，携带 B 与 highest_id
    S->>S: 验证 c，建立本次发现边界
    Note over S,P: HELLO 不停止操作，不续期保活，不清故障，不自动 ARM
    S->>P: PING 与 STATE，使用 B 和递增 id
    P-->>S: 当前保活与状态结果
    opt 需要核对原在途操作
        S->>P: RESULT，目标为原普通请求 id
        P-->>S: 保留结果或 RESULT_EXPIRED
        S->>S: 结合日志核对，找不到结果不等于未执行
    end
    Note over S,P: 已有故障或未知结果先进入图 14，不能直接准备运动
    S->>P: PROBE，读取板状态与计数
    P->>M: 有界查询，不发送运动
    M-->>P: 已验证的板级反馈
    P-->>S: 查询结果与证据来源
    opt 现场条件允许且已明确授权
        S->>P: 显式 ENABLE、REF 等准备请求
        P-->>S: 各请求的独立结果
    end
    S->>P: ARM，匹配状态与配置版本
    P-->>S: 许可已建立，IDLE
    Note over S,P: 具体运动仍需满足本资源的参考、行程、阀与机械条件
```

每次握手串行等待回复。超时后废弃本次 c，再次握手使用新值。生成方式与长度在实现前固定，不能复用固定常量作为新鲜校验值。

## 图 3：单条原语正常执行

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant M as 电机控制板
    S->>S: 校验任务、预算、资源版本与队列位置
    S->>L: 写入 B、id=n、参数与完整发送意图
    L-->>S: 刷盘成功
    S->>S: 在发送边界复核任务与版本
    S->>P: Q，B，n，单条运动原语
    P->>P: 检查 boot、编号、许可、资源与范围
    P-->>S: A，B，n，ACCEPTED
    P->>M: 下发完整运动帧
    Note over S,M: A 与串口写入成功均不是运动完成
    loop 截止时间内推进
        P->>M: 仲裁后的有界状态查询
        M-->>P: 完整且有效的反馈
        S->>P: PING 或只读 STATE，使用新 id
        P-->>S: 保活或状态结果，不阻塞运动推进
    end
    M-->>P: 满足该原语的完成规则
    P-->>S: R，B，n，OK 及执行证据
    S->>L: 保存终态与资源更新
    L-->>S: 刷盘成功
    S->>S: 提交动作进度，再决定是否发送下一单元
```

普通单元在服务端 FIFO 排队。图中保活和查询的编号按实际发送顺序分配，不重用 n，也不改变原执行截止时间。

## 图 4：平台平移与水泵取液并行

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant B1 as 板 1 平台
    participant B2 as 板 2 水泵
    S->>L: 保存 PAR 的 B、id=n、两个成员及发送意图
    L-->>S: 刷盘成功
    S->>P: PAR n，成员 0 为 MXY，成员 1 为 PMOVE WATER
    P->>P: 全体校验并预留资源，确认并发能力已验证
    P-->>S: A，n，ACCEPTED
    par 成员 0
        P->>B1: 完整平台运动帧，双 X 联动
        B1-->>P: 平台运动按规则完成
        P-->>S: E MEMBER，n，index=0，OK
    and 成员 1
        P->>B2: 完整水泵有限运动帧
        B2-->>P: 水泵运动按规则完成
        P-->>S: E MEMBER，n，index=1，OK
    end
    Note over P,B2: 两路 UART 各自串行，运动可重叠，不承诺同时启动
    S->>L: 保存已收到的成员结果
    P->>P: 全体成员终态成功，形成组终态
    P-->>S: R，n，OK，包含两个成员结果
    S->>L: 保存整组终态与进度依据
    L-->>S: 刷盘成功
    S->>S: 推进下一执行单元
```

成员可按任意顺序完成。事件即使遗漏，整组 R 仍需包含全体成员结果。一个成员完成不能使其他客户端插入组内。

## 图 5：副作用前拒绝、坏帧与重复请求

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机控制板
    S->>P: 普通请求 n 或 PAR n
    alt CRC、长度或帧结构损坏
        P->>P: 丢弃至明确行界，不执行
        P-->>S: 可限流返回 E ERROR，关联字段不可信
        S->>S: 等待合法关联结果；超时转图 9
    else 帧有效但许可、范围、版本、BUSY 或组条件无效
        P-->>S: R，n，REJECTED，effect=N
        Note over P,M: 未发送任何成员的运动帧
        S->>S: 保存拒绝原因，按错误策略处置，不自动改参重投
    else 收到仍保留的同 B、同 n、同内容请求
        P-->>S: 返回原受理状态或原终态
        Note over P,M: 不再次下发运动
    else 同编号不同内容或旧结果已经覆盖
        P-->>S: ID_CONFLICT、STALE_ID 或 RESULT_EXPIRED
        S->>S: 保留冲突或未知依据，不把旧请求改成新编号自动重投
    end
```

共享服务不自动重发运动。图中的重复请求分支规定 Pico 收到重复字节时的处理，不授权调用方使用重发代替结果核对。

## 图 6：普通暂停与取消

```mermaid
sequenceDiagram
    participant U as 调用方
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    Note over S,P: 单元 n 已受理，可能包含两个并行成员
    U->>S: 暂停或取消，匹配任务版本
    S->>L: 保存管理请求与状态变化
    L-->>S: 刷盘成功
    S-->>U: 请求已受理，当前为 pausing 或 cancelling
    S->>S: 停止提交后续单元，撤回尚未发送节点
    Note over S,P: 普通暂停或取消不发送 ABORT，不拆开已受理组
    P-->>S: 成员结果及整组 R
    S->>L: 保存所有结果
    L-->>S: 刷盘成功
    alt 单元正常完成且请求为暂停
        S->>S: 提交该单元进度，任务 paused
        U->>S: 明确恢复，匹配当前任务版本
        S->>S: 校验恢复条件后从下一未发送单元重新排队
    else 单元正常完成且请求为取消
        S->>S: 任务 cancelled，剩余与收尾节点不执行
    else 任一成员故障、中断、超时或未知
        S->>S: 任务 paused 并锁定，保留取消意图
        S-->>U: 要求人工核对，禁止原位续跑
    end
```

状态修改与末条命令完成竞争时，以已提交状态串行判定。无在途单元时，暂停或取消可以直接生效。

## 图 7：主动 ABORT 或视觉失联

```mermaid
sequenceDiagram
    participant U as 用户或视觉监控
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant M as 两块电机板
    Note over S,P: 目标普通请求为 n，ABORT 使用另一个递增编号 k
    U->>S: 显式中断，或滴定视觉失联
    S->>S: 冻结后续单元，撤销未发送运动
    S->>L: 保存中断原因、目标 n 与发送意图
    L-->>S: 刷盘成功
    S->>P: ABORT，id=k，target_id=n，绕过普通队列
    P->>P: 验证 boot 与目标，关闭继续启动入口
    P-->>S: A，k，中断请求已受理
    P->>M: 在完整帧边界优先发送全板 STOP
    Note over P,M: 隔离旧 RUN 应答，不把下一个 OK 当作停止确认
    alt 停止按已验证规则确认
        M-->>P: 停止确认及可取得的计数
        P-->>S: ABORT k 的结果与目标 n 的终态
        Note over S,P: 已完成成员保持 OK；中断量未知仍标 effect=U
    else 停止无法确认
        P-->>S: STOP_UNCONFIRMED，目标 n 为 UNKNOWN
        P->>P: 保持 FAULT
    else 目标 n 已先行完成
        P-->>S: 返回目标已结束事实，不停止不同编号的新单元
    end
    S->>L: 保存控制请求、目标与各成员结果
    L-->>S: 刷盘成功
    S->>S: 不自动恢复已撤销节点，按故障或竞争事实处理
```

ABORT 的受理、ABORT 自身结果与目标组终态分别关联，不承诺两条终态的固定到达顺序。原操作确已中断时，核对后重新提交计划。

## 图 8：成员启动失败或执行截止时间到期

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B1 as 板 1
    participant B2 as 板 2
    Note over S,P: PAR n 全体参数已校验，Pico 已返回 A
    P->>B1: 启动成员 0
    alt 成员 1 启动失败
        P->>B2: 尝试启动成员 1
        B2-->>P: 明确拒绝或通信故障
    else 成员已经启动，但超时或出现故障
        P->>B2: 启动成员 1
        P->>P: 到达成员截止时间，或收到有效故障反馈
    end
    P->>P: 关闭剩余启动入口，标记故障并进入停止处置
    P->>B1: 请求 STOP
    P->>B2: 请求 STOP
    Note over P,B2: 成员 0 可能已完成或仍在运动，分别保留事实
    alt 影响与停止均有明确依据
        B1-->>P: 已完成或停止反馈
        B2-->>P: 未执行或停止反馈
        P-->>S: R，n，FAILED，包含各成员事实
    else 任一影响或停止无法确定
        P-->>S: R，n，UNKNOWN，未知字段为问号
    end
    P->>P: 保持故障锁定，不启动下一普通单元
    S->>S: 保存结果，暂停并禁止原位续跑
```

启动帧已可能发送但应答丢失时，不能把成员记为 NOT_STARTED。只有确有未下发或明确拒绝依据时，才记录无设备影响。

## 图 9：共享服务等待受理或终态超时

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    S->>P: 普通请求 n，发送意图已经刷盘
    Note over S,P: A 或 R 未能完整到达，执行影响尚不确定
    S->>S: 等待截止，暂停任务并冻结新运动，不重发 n
    S->>L: 记录超时、发送边界及结果不确定
    L-->>S: 刷盘成功
    alt 通信仍可用且 boot 未变
        S->>P: STATE 与 RESULT n，使用新请求编号
        P-->>S: 当前或保留结果，或 RESULT_EXPIRED
        opt 仍有目标操作在途，且需要中断
            S->>P: ABORT，target_id=n，独立控制路径
            P-->>S: 控制与目标结果，按图 7 处理
        end
        P-->>S: 原 n 的迟到 R 或成员事件
        S->>L: 关联到原操作作为核对证据
        L-->>S: 刷盘成功
        S->>S: 不由迟到结果自动解除锁定或继续原任务
    else 断连或发现 boot 已变化
        S->>S: 转入图 10 或图 11，保持原结果待核对
    end
```

主机等待超时与 Pico 执行超时分别判断。前者不能证明电机超时或已经停止，后者由 Pico 尝试停止整组。MCP 同步等待超时只影响客户端等待，不等于这里的设备命令超时。

## 图 10：共享服务与 Pico 连接失效

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机控制板
    Note over S,P: 有限单元 n 已受理，随后主机连接失效
    S->>S: 检测断连，停止后续发送，保留未知结果
    P->>P: PING 保活过期，不再受理新普通单元
    Note over P,M: 当前已受理单元仍按原成员和截止时间执行
    alt 当前单元在截止时间内完成
        M-->>P: 全体成员完成反馈
        P->>P: 保留终态，进入 HOLD
    else 成员自身故障或执行超时
        P->>M: 尝试停止整组
        P->>P: 保留各成员结果，进入 FAULT
    end
    S->>P: 重连后 HELLO，使用新的 challenge
    P-->>S: 匹配回复，boot 与高水位及当前模式
    S->>P: PING、STATE、RESULT n，使用新编号
    P-->>S: HOLD 或 FAULT，以及保留结果
    S->>S: 保存核对依据，不自动恢复原任务或运动许可
    Note over S,P: 只有连接恢复，没有人工处置，不能越过锁定
```

Pico 在保活期限到达前不能凭静默立即断定主机已失联。单个 MCP 客户端退出不触发本图，设备服务仍运行；视觉失联使用图 7 的中断规则。

## 图 11：Pico 重启及握手中再次复位

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机控制板
    Note over S,P: 原启动 B1 中，单元 n 已受理或可能发送
    P->>P: 复位，RAM 操作记录丢失，启动标识变为 B2
    Note over P,M: 控制板可能继续运动，Pico 不自动发 STOP 或使能
    Note over P: UNARMED，参考与现场状态待确认
    S->>P: 残留请求，携带 B1
    P-->>S: BOOT_MISMATCH，拒绝旧启动请求
    S->>S: 冻结发送与旧回调，原单元标为待核对
    S->>P: HELLO，challenge=c2
    P-->>S: 回显 c2，boot=B2，当前状态及高水位
    alt Pico 保持 B2 运行
        S->>P: STATE 与 PROBE，核对控制板与资源
        P-->>S: 当前状态和证据，不恢复旧结果缓存
        S->>S: 人工核对后准备新计划，不续跑原单元
    else 回复产生后 Pico 再次复位为 B3
        S->>P: 后续请求携带 B2
        P-->>S: BOOT_MISMATCH，保持 UNARMED
        S->>P: 再次 HELLO，使用新的 challenge=c3
        P-->>S: 回显 c3，boot=B3
        S->>S: 重新核对，不能沿用 B2 的版本与许可
    end
```

图中 B1、B2、B3 的区分依赖启动标识生成规则。标识生成与跨复位缓冲验证是实现前置项，不能把图示当作已证明的运行时保证。

## 图 12：共享服务重启，Pico 未重启

```mermaid
sequenceDiagram
    participant O as 原共享服务
    participant L as JSONL 日志
    participant N as 新共享服务
    participant P as Pico
    Note over O,P: 原单元 n 在途，或旧 HELLO 与 STATE 回复仍未读取
    O->>O: 异常退出
    N->>L: 持锁后读取有效日志与恢复基线
    L-->>N: 原任务、发送边界与已持久化结果
    N->>N: 原未结束任务标 interrupted，关闭设备发送入口
    N->>P: HELLO，新的 challenge=c_new
    P-->>N: 可能先收到旧 HELLO 或旧 STATE 回复
    N->>N: 忽略不匹配 c_new 的发现回复，旧结果不推进新流程
    P-->>N: 回显 c_new，当前 B、highest_id 与模式
    Note over N,P: Pico 未重启，boot 不变，仍须检验本次发现回复
    N->>N: 从有效高水位之后继续分配编号，不清零 Pico 计数
    N->>P: STATE、RESULT n
    P-->>N: 在途或保留结果，以及当前许可和故障
    Note over N,P: 保活可能尚未过期，也可能已进入 HOLD 或 FAULT
    N->>L: 保存重建状态与核对结果
    L-->>N: 刷盘成功
    N->>N: 原任务保持 interrupted，不因查询成功重新运行
```

需要停止仍在运行的原操作时，显式走 ABORT。HELLO 不隐式停止原操作，设备查询不能把服务重启后的终态任务变回 running。

## 图 13：关键持久化失败

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    alt 发送意图写入或刷盘失败
        S->>L: 写入完整发送意图并同步
        L-->>S: 失败
        S->>S: 不向 Pico 发送该单元，停止新设备动作
        Note over S,P: 是否确实未发送以发送边界为依据，不能只看日志缺项
    else 在途命令结果已经到达，但保存失败
        P-->>S: R，n，可能为 OK 或故障结果
        S->>L: 保存结果并同步
        L-->>S: 失败
        S->>S: 保留内存证据并报告存储故障，不推进或发送下一单元
        Note over S,P: 继续接收在途反馈与维持通信，文件恢复可写不等于可以续跑
    end
    Note over S,P: 如另有执行故障，仍需要停止处置；控制消息持久化失败的处理待定义
```

既有规格要求关键记录先刷盘再产生新设备动作。存储失败时是否允许例外发送停止控制消息，尚无已确认规则，本图不推定有该例外。该点需在故障控制实现前单独确定。

## 图 14：人工核对与恢复边界

```mermaid
sequenceDiagram
    participant U as 用户或管理端
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    Note over S,P: 通信已重新确认，但 HOLD、FAULT 或服务端未知锁定仍存在
    S->>P: STATE、RESULT 与获准的 PROBE
    P-->>S: 当前状态、停止依据与可用计数
    S-->>U: 展示未知影响、已完成成员与所需现场核对
    alt 控制板仍运动或停止无法确认
        S->>S: 保持锁定，禁止直接 RECOVER 或 ARM
        Note over U,P: 需要进一步明确停止与现场状态，不宣称软件已急停
    else 核对与必要的明确处置已完成
        U->>S: 明确提交处置依据与参考声明
        S->>L: 保存人工核对和管理请求
        L-->>S: 刷盘成功
        S->>P: RECOVER，匹配当前状态与配置
        P-->>S: 可解除故障已清除，仍未授权运动
        opt 需要重新建立资源参考
            S->>P: 显式 REF；可靠硬件回零按其许可流程单独执行
            P-->>S: 参考来源与新版本
        end
        S->>P: 显式 ARM，匹配最新版本
        P-->>S: 取得运动许可
        alt 原任务只有正常的手动暂停
            U->>S: 明确恢复原任务
            S->>S: 满足全部恢复条件后，从下一未发送单元继续
        else 原任务曾故障、中断、超时或结果未知
            U->>S: 结束原任务并重新提交计划
            S->>S: 按现场液量与新计划重新校验，不补跑原组
        end
    end
```

RECOVER、参考声明、ARM 与任务恢复是不同操作。握手、状态查询、连接恢复和控制板计数可读，都不能单独代表用户已经授权恢复实验。

## 验证要求与未决边界

图号同时作为后续模拟和实机故障注入的场景索引。至少覆盖以下情况：

- 旧 HELLO 回复先到，新 challenge 匹配后才开放后续流程。
- 握手回复排队后再次软复位或硬复位，不接受旧 boot 下的后续请求。
- PAR 成员乱序完成、成员事件遗漏及第二成员启动失败。
- 主机应答超时与 Pico 执行超时分别触发各自处置，不重发运动。
- RUN 迟到应答不被误认成 STOP 确认。
- 保活失效后保留当前有限单元的截止时间，重连不解锁。
- 发送意图或结果落盘失败后，普通发送入口保持关闭。

以下内容仍需确定或验证：

- boot 的生成方式和区分保证。
- challenge 的长度与生成方式。
- 实际主机传输的有序与缓冲边界。
- 控制板完成和停止语义。
- 执行与保活期限。
- 持久化不可用时停止控制消息的规则。
