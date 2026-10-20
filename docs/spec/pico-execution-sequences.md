# 共享服务与 Pico 命令执行时序

## 当前方案与符号

共享服务独占 Pico 连接，使用严格连续请求编号。主动 SYNC 通过本次新鲜校验值与有序输出建立边界。通信门禁与运动许可分别表达。

字段以[LW1 协议](<pico-protocol.md>)为准。目标见[固件重写目标](<../../firmware/docs/intent/002-pico-firmware-rewrite.md>)，提交边界见[持久化规格](<../../shared-service/docs/spec/persistence.md>)，任务恢复见[任务生命周期](<../../shared-service/docs/spec/task-lifecycle.md>)。

- `n` 表示普通请求编号，`L` 表示 Pico 最近登记编号。
- `g` 表示服务本地通信代次，仅用于记录和回调关联。
- `c` 表示本次 SYNC 的新鲜校验值，握手使用 id=0。
- A REGISTERED 表示协议登记；R 表示登记后的业务结果；E 表示事件。
- 所有普通请求先 A 再 R，业务拒绝和查询也消耗编号。
- 图中消息省略 CRC、完整参数和非关键结果字段。
- 电机板完成与停止反馈代表待验证的驱动契约，实际位置和液量另有测量依据。

## 场景索引

| 图号 | 场景 | 核心边界 |
|---|---|---|
| 1 | 总流程 | 单个待确认请求与独立设备终态 |
| 2 | 启动与主动同步 | UNSYNCED、匹配校验值和新本地代次 |
| 3 | 正常原语 | A 后可登记后续控制，R 刷盘后推进动作 |
| 4 | 显式并行组 | 一个编号、两个成员、全组终态 |
| 5 | 业务拒绝、坏帧与重复 | 登记消耗编号，失步进入未同步 |
| 6 | 暂停与取消 | 未编号描述可撤回，已提交请求固定 |
| 7 | HALT 与视觉失联 | A 不明先有界同步，再停止当前目标 |
| 8 | 成员失败或执行超时 | Pico 独立尝试停止全组 |
| 9 | 登记确认或终态超时 | 不重发运动，同步后核对 |
| 10 | 保活失效 | UNSYNCED，当前有限单元继续至原期限 |
| 11 | Pico 重启与握手中复位 | 重新进入 UNSYNCED，编号回初值 |
| 12 | 服务重启 | 新鲜同步后采用 Pico 编号，旧任务 interrupted |
| 13 | 持久化失败 | 暂停发送提交与动作推进 |
| 14 | 人工恢复 | 同步、核对、设备解锁与任务处置分开 |
| 15 | 视觉受控急刹 | 确认已执行量、提交预算，不补原段余量 |
| 16 | 无活动单元的 HALT | 新鲜版本、原子门禁、全板停止与独立控制结果 |

## 图 1：总流程

```mermaid
flowchart TD
    A[取得串口独占权] --> B[冻结旧发送源 回调和任务推进]
    B --> C[SYNC id为0 携带新鲜校验值]
    C --> D{收到匹配回复}
    D -->|超时| E[保持关闭 有界重试或报告故障]
    E --> C
    D -->|是| F[建立本地代次 采用接收编号 查询现场]
    F --> G{需要处置故障或未知结果}
    G -->|是| H[人工核对与明确处置]
    G -->|否| I[显式准备与 ARM]
    H --> I
    I --> J[未编号描述排队 选择下个请求]
    J --> K[锁定待确认槽 计算候选编号]
    K --> L[关键发送意图刷盘并提交发送]
    L --> M{取得该编号 A}
    M -->|超时或协议失步| B
    M -->|是| N[提交确认编号 释放协议待确认槽]
    N --> O[等待设备终态 期间可逐条登记查询与控制]
    O --> P{业务和执行结果}
    P -->|业务拒绝| Q[保存拒绝原因 按策略处置]
    P -->|全体成功且刷盘| R[提交进度 判断暂停取消或下一单元]
    P -->|视觉单泵受控终结且刷盘| R
    P -->|执行故障或未知| S[暂停并锁定 不补跑成员]
    S --> H
    R -->|继续| J
```

通信重新同步保留当前有限操作，原执行截止时间持续生效。图中的登记确认槽与设备活动槽是两个不同对象。

## 图 2：启动、同步屏障与准备

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant T as 有序输出与主机接收流
    participant M as 电机控制板
    Note over P: 启动通信 UNSYNCED，运动 UNARMED，L=0
    Note over P,M: 仅初始化通信，现场与参考状态另行核对
    S->>S: 冻结旧发送源和旧回调
    S->>P: 在已提交字节之后追加 SYNC 0，challenge=c
    P->>P: 撤销后续运动许可，保留 L、活动操作与故障
    P->>T: 原子形成快照，回复排在此前入队输出之后
    T-->>S: 旧回复或不匹配校验值的同步回复
    S->>S: 隔离旧流程
    T-->>S: R 0，回显 c，L、通信 SYNCED、活动与模式
    S->>S: 建立本地代次 g，确认基准设为 L
    S->>P: PING，id=L+1
    P-->>S: A REGISTERED，L+1
    P-->>S: R，L+1，保活结果
    S->>P: STATE，id=L+2
    P-->>S: A REGISTERED，L+2
    P-->>S: R，L+2，当前状态与版本
    opt 需要核对在途或故障
        S->>P: 按连续编号逐条提交 RESULT 或 PROBE
        P-->>S: 各请求分别 A、R
        S->>S: 保存当前核对依据，按图 14 处置
    end
    opt 当前条件允许且已授权
        S->>P: 按连续编号显式准备并 ARM
        P-->>S: 各请求分别 A、R
    end
```

一次只等待一个 SYNC。同步回复丢失时，废弃 c，在有界恢复流程中使用新校验值。SYNC 保留 Pico 本次运行内的编号与执行记录，运动许可另行建立。

## 图 3：单条原语正常执行

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant M as 电机板
    S->>S: 选择未编号描述，锁定待确认槽，计算 n
    S->>L: 保存实例、本地代次 g、n、完整描述和发送意图
    L-->>S: 刷盘成功
    S->>P: Q n，有限设备原语
    P->>P: 通信已同步，编号恰为 L+1，登记内容并更新 L
    P-->>S: A n REGISTERED
    S->>S: 提交确认编号 n，协议待确认槽释放
    P->>P: 校验设备条件并预留资源
    P->>M: 下发完整运动帧
    loop 运动仍在执行
        S->>P: PING 或 STATE，使用下一连续编号
        P-->>S: 本请求 A，随后 R
        P->>M: 仲裁后的有界反馈查询
        M-->>P: 有效状态反馈
    end
    M-->>P: 满足该原语完成规则
    P-->>S: R n OK，附执行证据
    S->>L: 保存设备终态与进度依据
    L-->>S: 刷盘成功
    S->>S: 推进下一设备执行单元
```

运动期间的查询和 PING 逐条等待 A，运动终态仍属于 n。协议编号按登记推进，动作进度按设备成功结果推进。

## 图 4：跨板显式并行组

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant B1 as 板 1 平台
    participant B2 as 板 2 水泵
    S->>S: 锁定发送提交，计算候选 n
    S->>L: 保存 g、n、全体成员及发送意图
    L-->>S: 刷盘成功
    S->>P: PAR n，成员 0 MXY，成员 1 PMOVE WATER
    P->>P: 登记请求，更新接收编号
    P-->>S: A n REGISTERED
    P->>P: 校验全体成员与组合能力，预留资源
    par 成员 0
        P->>B1: 完整平台运动帧
        B1-->>P: 已验证的完成反馈
        P-->>S: E MEMBER n，index=0，OK
    and 成员 1
        P->>B2: 完整水泵有限运动帧
        B2-->>P: 已验证的完成反馈
        P-->>S: E MEMBER n，index=1，OK
    end
    Note over P,B2: 两路 UART 各自串行，运动可重叠，不承诺同时启动
    P-->>S: R n OK，包含两个成员结果
    S->>L: 保存全组终态与已知成员事实
    L-->>S: 刷盘成功
    S->>S: 推进下一单元
```

业务校验失败时，Pico 在 A 后返回整组 REJECTED，编号已消耗，设备尚未下发。成员乱序完成仍按固定下标关联。

清洗所需的注射泵与水泵同板组，改为向板 2 提交一条包含两个通道的 ALLRUN。Pico 分别核对两个成员，全部成功后发送整组 R；其余登记、持久化和故障处置遵守同一流程。默认液路见[动作规格](<../../shared-service/docs/spec/action-behavior.md>)。

## 图 5：登记、拒绝、坏帧和重复

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机板
    Note over S,P: Pico 预期新编号 n
    S->>P: 普通请求
    alt 帧完整且编号为 n，但业务不允许
        P->>P: 登记 n 并推进接收编号
        P-->>S: A n REGISTERED
        P-->>S: R n REJECTED，effect=N
        S->>S: 下一请求使用 n+1，记录业务拒绝
        Note over P,M: 无成员运动帧下发
    else CRC、帧结构损坏或新编号大于 n
        P->>P: 接收编号保持原值，通信 UNSYNCED
        P-->>S: 限流 E ERROR，报告原因与预期编号
        S->>S: 冻结发送，转 SYNC
    else 保留的同编号同内容重复
        P-->>S: 原 A 与可用的原结果
        Note over P,M: 无再次设备下发，接收编号保持原值
    else 同编号内容冲突
        P-->>S: E ERROR ID_CONFLICT
        P->>P: 通信 UNSYNCED
    else 旧编号记录已覆盖
        P-->>S: E ERROR STALE_ID 或 RESULT_EXPIRED
        S->>S: 核对关联，必要时 SYNC
    end
```

UNSYNCED 期间只有有效 SYNC 可建立通信边界。普通请求返回 NEED_SYNC 事件，保持当前接收编号。协议错误发生在登记前，使用 E 而非业务 R。

## 图 6：普通暂停与取消

```mermaid
sequenceDiagram
    participant U as 调用方
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    U->>S: 暂停或取消，匹配任务版本
    S->>L: 保存管理请求与状态
    L-->>S: 刷盘成功
    S->>S: 撤销或暂缓未编号描述
    opt 已有请求处于发送提交阶段
        S->>S: 保持该请求内容，等待提交结果
        P-->>S: A REGISTERED，或等待超时转 SYNC
    end
    Note over S,P: 已受理有限单元按原成员继续，普通暂停取消不发 HALT
    P-->>S: 成员结果与整组终态
    S->>L: 保存结果与进度依据
    L-->>S: 刷盘成功
    alt 单元正常结束且请求为暂停
        S->>S: 任务 paused
        U->>S: 明确恢复并匹配当前版本
        S->>S: 从下一未提交单元重新排队
    else 单元正常结束且请求为取消
        S->>S: 任务 cancelled，剩余与收尾节点撤回
    else 任一成员故障、故障中断、超时或未知
        S->>S: paused 并锁定，保留取消意图
        S-->>U: 请求核对后结束原任务并重新提交计划
    end
```

普通取消在描述仍未提交时生效。已经进入提交阶段的请求以登记或故障处置结束本次提交，避免在正常通信中留下编号空缺。

## 图 7：HALT 与视觉失联

```mermaid
sequenceDiagram
    participant U as 用户或视觉监控
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    participant M as 两块电机板
    U->>S: 明确中断或滴定视觉失联
    S->>S: 冻结后续运动描述，优先安排停止控制
    opt 上一登记确认不明或通信未同步
        S->>P: SYNC 0，新的 challenge=c
        P->>P: 关闭后续运动许可，当前有限单元按原期限继续
        P-->>S: 匹配 c，返回 L 与当前活动快照
        S->>S: 建立本地新代次，核对当前目标
    end
    S->>L: 保存当前代次、候选 L+1、HALT 目标和意图
    L-->>S: 刷盘成功
    S->>P: HALT L+1，参数 n,0
    P-->>S: A L+1 REGISTERED
    alt 活动目标仍为 n
        P->>P: 原子校验目标，关闭普通受理，撤销许可
        P->>M: 在完整 UART 帧边界请求板级全板 STOP
        Note over P,M: RUN 迟到应答不能作为 STOP 确认
        alt 停止按已验证规则确认
            M-->>P: 停止反馈与可得计数
            P-->>S: 原目标终态，随后 HALT 的 R
        else 停止无法确认
            P-->>S: 原目标 UNKNOWN，HALT 停止未确认
            P->>P: 保持 FAULT
        end
    else 目标已完成或被其他单元替代
        P-->>S: R REJECTED TARGET_MISMATCH，无停止副作用
        S->>P: 新编号 STATE 与必要 RESULT 查询
        P-->>S: 当前快照与原保留结果
    end
    S->>L: 保存控制、目标及成员事实
    L-->>S: 刷盘成功
    S->>S: 中断的原任务禁止原位续跑
```

确认已知且通信有效时直接选择下一连续编号。同步失败则报告通信故障，停止请求尚未登记，Pico 自身执行截止时间仍生效。若原目标已结束但仍需停止设备，服务先读取新鲜状态。无活动单元时按图 16 提交新的 HALT，不把旧目标改指新单元。

## 图 8：成员启动失败或执行超时

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B1 as 板 1
    participant B2 as 板 2
    Note over S,P: PAR n 已登记，业务校验通过
    P->>B1: 启动成员 0
    alt 成员 1 启动失败
        P->>B2: 尝试启动成员 1
        B2-->>P: 明确拒绝或通信故障
    else 已启动成员发生故障或执行超时
        P->>B2: 启动成员 1
        P->>P: 有效故障反馈或原截止时间到期
    end
    P->>P: 关闭剩余启动入口
    P->>B1: 请求 STOP
    P->>B2: 请求 STOP
    Note over P,B2: Pico 内部停止处置独立于主机登记确认和同步
    alt 影响与停止均有明确依据
        B1-->>P: 完成或停止反馈
        B2-->>P: 未执行或停止反馈
        P-->>S: R n FAILED，保留全部成员事实
    else 任一执行影响或停止未知
        P-->>S: R n UNKNOWN，未知量使用问号
    end
    P->>P: 故障锁定
    S->>S: 保存证据，暂停原任务
```

已可能下发的成员不能记为 NOT_STARTED。成功成员保留成功结果。该流程在通信 UNSYNCED 时仍有界推进。

## 图 9：登记确认或执行终态超时

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    S->>P: 请求 n，关键意图已刷盘
    alt A 未在期限内取得
        S->>S: 保留 pending n，冻结后续编号
    else A 已取得，但设备 R 超时
        P-->>S: A n REGISTERED
        S->>S: 原设备结果待核对，冻结后续运动
    end
    S->>L: 保存超时、发送边界与待核对状态
    L-->>S: 刷盘成功
    S->>P: SYNC 0，challenge=c
    P->>P: 保留 L、活动操作与故障，撤销后续运动许可
    alt 匹配回复在期限内取得
        P-->>S: R 0，回显 c，L 与活动快照
        S->>S: 建立新代次，采用 L 作为序列基准
        S->>P: RESULT 或 STATE，id=L+1
        P-->>S: A L+1，随后查询 R
        opt 仍有需要停止的当前操作
            S->>P: 下一连续编号 HALT 当前目标
            P-->>S: A，随后控制与目标 R
        end
        S->>S: 结果作为核对依据，未知原任务保持锁定
    else 同步超时或传输故障
        S->>S: 保持关闭，报告故障并进入人工处置
    end
```

SYNC 不自动重发 n。迟到结果用于原记录核对。MCP 同步等待超时只影响客户端等待，不触发这里的设备协议恢复。

## 图 10：保活失效与连接恢复

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机板
    Note over S,P: 当前有限单元已经受理，随后连接失效
    S->>S: 停止提交，保留 pending 和设备结果证据
    P->>P: 保活过期，通信 UNSYNCED，运动许可撤销
    alt 当前单元正常结束
        M-->>P: 全部成员完成反馈
        P->>P: 保留结果，运动模式 HOLD
    else 成员自身执行故障或超时
        P->>M: 尝试停止整组
        P->>P: 保留结果，运动模式 FAULT
    end
    S->>P: 重连后 SYNC 0，新的 challenge
    P-->>S: 匹配回复，保留的 L、模式与活动快照
    S->>P: 采用下一连续编号逐条查询
    P-->>S: 各请求 A、R
    S->>S: 保存核对依据，保持必要锁定
```

单个 MCP 客户端退出由共享服务处理。滴定视觉失联走图 7；Pico 依照保活期限判断共享服务连接是否失效。

## 图 11：Pico 重启及握手中再次复位

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant M as 电机板
    Note over S,P: 原单元 n 已登记或可能发送
    P->>P: 复位，RAM 编号与记录回初值，通信 UNSYNCED
    Note over P,M: 控制板可能继续运动，启动只初始化通信
    S->>P: 旧普通请求
    P-->>S: E NEED_SYNC，不登记
    S->>S: 冻结旧流程，原单元保持待核对
    S->>P: SYNC 0，challenge=c2
    P-->>S: 回显 c2，L=0，通信 SYNCED，运动 UNARMED
    alt Pico 持续运行
        S->>P: STATE 1
        P-->>S: A 1，随后当前状态 R
        S->>S: 取得新参考依据并人工核对原操作
    else 同步回复产生后 Pico 再次复位
        P->>P: 再次回到 UNSYNCED
        S->>P: 后续状态变更请求
        P-->>S: E NEED_SYNC，不登记
        S->>P: SYNC 0，新的 challenge=c3
        P-->>S: 回显 c3 与当前快照
    end
```

相同数字可能在 Pico 重启后再次出现。通信门禁与已验证的同步屏障隔离旧消息，服务本地代次区分日志和回调。图示依赖端到端有序、无已交付字节重放。

## 图 12：共享服务重启

```mermaid
sequenceDiagram
    participant O as 原服务
    participant L as JSONL 日志
    participant N as 新服务
    participant P as Pico
    Note over O,P: 原单元可能仍在运行，服务缓冲可能有旧回复
    O->>O: 异常退出
    N->>L: 持锁后恢复有效记录
    L-->>N: 原任务、候选编号、登记与结果记录
    N->>N: 原未结束任务 interrupted，关闭旧发送和回调
    N->>P: SYNC 0，challenge=c_new
    P->>P: 保留当前 L 与执行，撤销后续运动许可
    P-->>N: 旧回复或不匹配校验值的回复
    N->>N: 隔离旧回复
    P-->>N: 匹配 c_new 的快照
    N->>N: 建立本地新代次，采用返回的 L
    N->>P: 当前 STATE 或 RESULT，使用 L+1
    P-->>N: A，随后核对结果 R
    N->>L: 保存重建状态与核对关系
    L-->>N: 刷盘成功
    Note over N,P: 若需停止原操作，继续下一连续编号提交 HALT
    N->>N: 原任务保持 interrupted
```

服务重启后没有可靠的旧待确认槽，先通过握手重建认知。当前编号是查询索引，原任务身份和恢复能力由持久化记录决定。

## 图 13：持久化失败

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    S->>S: 选定请求，锁定提交并计算候选 n
    alt 发送意图写入或刷盘失败
        S->>L: 保存完整意图
        L-->>S: 失败
        S->>S: 发送提交转故障处置，停止新动作
        Note over S,P: 已确认编号保持原值，是否已发送按实际边界判断
    else A 已到，但登记记录保存失败
        S->>P: 请求 n，发送意图已刷盘
        P-->>S: A n REGISTERED
        S->>L: 保存登记事实
        L-->>S: 失败
        S->>S: 保留内存证据，关闭下一设备提交
    else R 已到，但设备结果保存失败
        P-->>S: R n
        S->>L: 保存终态
        L-->>S: 失败
        S->>S: 不提交下一动作进度，报告存储故障
    end
    opt 存在活动单元或控制板停止依据不明
        S->>S: 冻结旧发送回调，保留未落盘证据
        opt 上一登记确认不明
            S->>P: 有界 SYNC，取得新鲜通信基准
            P-->>S: 匹配校验值的快照
        end
        S->>P: 新编号 STATE 与必要 RESULT 查询
        P-->>S: 当前活动目标、状态版本与保留结果
        alt 存在活动单元 n
            S->>P: 下一连续编号 HALT，参数 n,0
        else 无活动单元，当前状态版本为 v
            S->>P: 下一连续编号 HALT，参数 0,v
        end
        P-->>S: A 及停止控制结果
        S->>S: 标记证据缺口，原任务保持锁定
    end
```

权威存储故障时，服务冻结旧发送回调，仍通过唯一发送器完成必要同步、查询与故障 HALT。停止不等待日志恢复，发送和结果保留于有界内存并标记证据缺口。恢复写入后先验证日志并重新核对，原任务保持锁定。完整规则见[受限故障停止](<lw1-control.md#权威存储故障停止>)。

## 图 14：人工恢复

```mermaid
sequenceDiagram
    participant U as 用户或管理端
    participant S as 共享服务
    participant L as JSONL 日志
    participant P as Pico
    S->>P: 必要时先 SYNC，建立当前通信代次
    P-->>S: 当前接收编号与模式
    S->>P: 按连续编号逐条 STATE、RESULT 或 PROBE
    P-->>S: 各请求 A、R
    S-->>U: 展示当前影响、成员结果与核对事项
    alt 控制板仍运动或停止无法确认
        S->>S: 保持锁定，继续明确停止与现场处置
    else 已完成明确核对与处置
        U->>S: 提交人工依据与所需管理操作
        S->>L: 保存人工核对和管理意图
        L-->>S: 刷盘成功
        S->>P: 连续编号 RECOVER，匹配状态与配置
        P-->>S: A，随后 R，许可仍关闭
        opt 需要重建参考
            S->>P: 连续编号 REF 或按许可流程执行可靠回零
            P-->>S: 各请求 A、R
        end
        U->>S: 提交剩余现场核对项及当前版本
        S->>L: 统一提交新状态 案例解决及故障任务 failed
        L-->>S: 刷盘成功 原终态任务保持原值
        S->>P: 条件满足后明确提交连续编号 ARM
        P-->>S: A，随后许可结果 R
        alt 原任务只有正常手动暂停且恢复条件满足
            U->>S: 明确恢复原任务
            S->>S: 从下一未提交单元重新排队
        else 原任务已故障结束或 interrupted
            U->>S: 提交新计划
            S->>S: 按现场状态重新校验
        end
    end
```

通信同步、设备故障解除、参考、ARM 与任务恢复分别记录。普通 SYNC 保留故障与原结果。人工核对可分步保存，全部通过后才完成案例。字段见[核对契约](<reconciliation.md>)。

## 图 15：视觉受控急刹与确认量

本图规定受控急刹开放后的业务时序。线协议与硬件能力验证完成前保持关闭。完整条件见[视觉契约](<vision-collaboration.md#受控急刹>)。

```mermaid
sequenceDiagram
    participant C as C# 分段适配器
    participant S as 共享服务
    participant J as 日志
    participant P as Pico
    C->>S: 急刹 原段目标与原窗口
    S->>S: 关闭旧窗口 阻止后续段
    alt 能证明原段未发送
        S->>J: 保存撤回结果与零执行量
    else 原段已进入发送提交
        S->>J: 保存停止意图
        J-->>S: 刷盘完成
        S->>P: ABORT 指向原段 遵守登记与同步边界
        P->>P: 核对控制板停止与执行脉冲
        P-->>S: 原段 R ABORTED 或原已完成结果 以及 ABORT 的 R
    end
    alt 停止和量均确认 且无故障
        S->>J: 提交确认量 预算 参考与进度
        J-->>S: 提交完成
        S-->>C: 原段结束 确认名义量
        alt 仍需加液且任务允许
            S-->>C: 新加液窗口
            C->>S: 按最新判断生成新段
        else 已确认最终终点
            S->>S: 保留终点 处理余液与收尾
        end
    else 停止或执行量未知
        S->>J: 记录证据与未知锁定
        S-->>C: 故障结果 禁止原位续跑
    end
```

受控急刹不补发原段剩余量。普通故障 HALT 仍按图 7 处置。

## 图 16：无活动单元的 HALT

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant J as 权威日志
    participant P as Pico
    participant B1 as 电机板 1
    participant B2 as 电机板 2
    S->>S: 冻结后续运动，准备设备停止
    opt 通信未同步或上一 A 不明
        S->>P: 有界 SYNC，使用新的校验值
        P-->>S: 新鲜通信基准与现场快照
    end
    S->>P: 连续编号 STATE SYSTEM
    P-->>S: A 与 R，active_id=0，state_version=v
    S->>J: 保存 HALT 目标 0、版本 v 与发送意图
    J-->>S: 刷盘完成
    S->>P: 下一连续编号 h，HALT 0,v
    P-->>S: A h REGISTERED
    alt 普通槽为空、版本仍为 v 且没有停止事务
        P->>P: 同一步骤关闭普通受理、撤销许可、进入 HALTING
        P->>B1: 板级 STOP
        P->>B2: 板级 STOP
        alt 两块板停止均确认
            P->>P: 无既有执行故障时 HOLD，否则保留 FAULT
            P-->>S: R h OK，target_id=0，目标字段 NONE
        else 停止失败或不确定
            P->>P: FAULT，保留未知依据
            P-->>S: R h FAILED 或 UNKNOWN
        end
    else 活动目标、版本或停止事务已变化
        P-->>S: R h REJECTED，无停止副作用
        S->>S: 重新查询并决定新的停止描述
    end
    S->>J: 保存独立控制结果与设备观测
    Note over S,P: 不生成普通目标结果，不改旧任务终态，不开放运动
```

HALT 的目标 0 表示没有普通单元，不表示无条件停止。即使设备曾从空闲变为运行再回空闲，旧状态版本也会失效。存储故障期间省略刷盘等待，仍保留目标与版本检查，按图 13 标记未落盘证据。

## 验证与未决边界

实机开放前至少验证：

- 正常编号严格连续，排队撤销保持未编号，提交中的普通取消等待结果。
- 业务拒绝先 A 再 R 并消耗编号，坏帧和跳号不登记。
- A 丢失或损坏时先 SYNC，HALT 使用同步后的下一编号。
- 同步保留活动操作与当前编号，原执行截止时间持续生效。
- 软复位、硬复位和握手中再次复位均恢复 UNSYNCED。
- 新鲜校验值与双向有序屏障隔离旧应答，传输不会重新播放已交付字节。
- 并行成员乱序完成、第二成员启动失败和停止未知保留各成员事实。
- 关键记录保存失败时关闭下一设备动作提交。
- 无活动 HALT 校验状态版本与空槽后立即关闭普通受理。
- 旧版本、目标变化与重复控制请求均不会停止后续新单元。

目标运行时为 Pico / Pico H、MicroPython 1.24.1。期限数值、challenge 上限与控制板反馈仍需实测。编号保留预算、异常响应和存储故障停止遵守[LW1 停止契约](<lw1-control.md>)。验证失败时保持实机能力关闭，先修订设计。
