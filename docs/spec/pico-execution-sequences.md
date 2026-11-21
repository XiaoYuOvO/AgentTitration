# 共享服务与 Pico 命令执行时序

请求字段与编号见[AT1 传输协议](<pico-protocol.md>)，运动模式、操作条件和停止结果见[操作与停止](<at1-control.md>)。图中 `n` 为新请求编号，`L` 为 Pico 最近登记的请求编号。

## 同步与保活恢复

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    S->>S: 暂停旧请求和回调
    S->>P: 有序提交 SYNC 0 与一次性 challenge
    P->>P: 撤销运动许可并取得当前快照
    P-->>S: R 0 回显 challenge 并报告 L 和活动状态
    S->>S: 验证回显并建立通信纪元
    S->>P: PING 请求 L+1
    P-->>S: A L+1 后返回 R L+1
    opt 需要核对在途操作
        S->>P: 连续编号提交 STATE 或 RESULT
        P-->>S: 每项 A 后返回对应 R
    end
```

同步回复排在已入队的输出之后。SYNC 保留本次 Pico 运行的编号和执行记录，有限操作按既定截止时间推进。Pico 复位后通信回到 `UNSYNCED`，须重新核对控制板状态。

## 登记与有限原语

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B as 控制板
    S->>P: Q n 有限设备原语
    P->>P: 校验协议帧头与编号，登记 n
    P-->>S: A n REGISTERED
    alt 原语满足前置校验
        P->>B: 下发有界运动
        opt 等待执行完成
            S->>P: PING 或 STATE，使用下一连续编号
            P-->>S: 本次请求的 A 和 R
        end
        B-->>P: 完成反馈
        P-->>S: R n 附终态与执行证据
    else 业务条件未满足
        P-->>S: R n REJECTED
    end
```

A 确认协议登记，R 表达执行或查询结果。登记前的损损坏帧或编号冲突按[连续编号规则](<pico-protocol.md#连续编号与协议登记>)处理。同编号同内容的重复请求返回保留的登记和结果。

## 显式并行组

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B1 as 控制板 B1
    participant B2 as 控制板 B2
    S->>P: Q n PAR，成员 0 为 MXY，成员 1 为 PMOVE WATER
    P-->>S: A n REGISTERED
    P->>P: 校验组合、成员及资源条件
    par 成员 0
        P->>B1: 平台运动请求
        B1-->>P: 成员反馈
        P-->>S: E MEMBER，index=0
    and 成员 1
        P->>B2: 水泵运动请求
        B2-->>P: 成员反馈
        P-->>S: E MEMBER，index=1
    end
    P-->>S: R n，包含两个成员结果
```

两路 UART 分别串行，成员运动可以重叠。同板双泵组采用一个板级命令并分别核对成员。启动失败或超时按[停止规则](<at1-control.md#halt-设备停止与控制竞争>)中断全组。

## 登记确认丢失后的核对

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    S->>P: Q n
    P--xS: A n 未取得
    S->>S: 暂停后续编号，保留待核对请求
    S->>P: 有界 SYNC，使用新 challenge
    P-->>S: 当前 L、活动编号与状态版本
    alt L 已达到 n
        S->>P: 使用新编号查询 RESULT n
        P-->>S: 已保留结果或 RESULT_EXPIRED
    else L 未达到 n
        S->>S: 核对是否未登记或 Pico 已复位
    end
```

原请求保留待核对状态。需要紧急停止时，依据当前活动编号和状态版本构造 HALT。

## ABORT 受控急刹

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B as 对应控制板
    S->>P: Q a ABORT，目标为单泵 PMOVE n
    P-->>S: A a REGISTERED
    alt 原段正在运行且能力已验证
        P->>B: 在完整 UART 帧边界停止
        B-->>P: 停止反馈与执行计数
        P-->>S: R n 原段终态
        P-->>S: R a 控制终态与确认执行脉冲
    else 原段已自然完成
        P-->>S: R a 附保留的原段结果
    else 目标不匹配或停止不确定
        P-->>S: R a 附拒绝或故障原因
    end
```

计数、参考或停止无法确认时按[急刹契约](<at1-control.md#abort-受控急刹>)保留已知证据和故障状态。视觉侧的确认量与后续段条件见[视觉协作](<vision-collaboration.md#受控急刹>)。

## HALT 设备停止

```mermaid
sequenceDiagram
    participant S as 共享服务
    participant P as Pico
    participant B1 as 控制板 B1
    participant B2 as 控制板 B2
    S->>P: STATE SYSTEM，读取当前活动编号及状态版本
    P-->>S: A 和 R，返回活动编号与版本 v
    S->>P: Q h HALT，活动目标使用 n,0，空闲使用 0,v
    P-->>S: A h REGISTERED
    alt 目标校验通过
        P->>P: 原子关闭普通受理并撤销运动许可
        P->>B1: 完整 UART 帧边界后发送停止
        P->>B2: 完整 UART 帧边界后发送停止
        B1-->>P: B1 停止反馈
        B2-->>P: B2 停止反馈
        P-->>S: R h 附两板停止状态和目标结果
    else 目标、版本或事务冲突
        P-->>S: R h REJECTED
    end
```

停止 OK 仅确认两块控制板停止。空闲目标只返回控制终态。活动目标保留单元与各成员的执行证据。恢复运动需完成[人工核对](<reconciliation.md>)及板端前置校验。
