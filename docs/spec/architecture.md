# 系统架构与跨组件边界

## 当前方案

项目由 DSH 插件、共享上位机服务和 PicoPython 固件组成。需求依据见[项目目标](<../intent/project.md>)。

DSH 插件与共享服务使用 1 个名为 agent-titration 的 npm 包，共同随 DSH bundle 发布。上位机采用 Node.js 24、npm 和 ESM。组件目录、包入口、构建与升级遵守[工程交付](<engineering-delivery.md>)。固件为 Pico / Pico H、MicroPython 1.24.1 的独立源码部署包。

| 组件 | 职责 | 内部架构 |
|---|---|---|
| DSH 插件 | preset、skill、MCP 适配、数据编辑面板和安装包资源装配 | [插件架构](<../../dsh/docs/spec/architecture.md>) |
| 共享上位机服务 | 串口独占、实验计划、命令调度、视觉协作及运行数据 | [共享服务架构](<../../shared-service/docs/spec/architecture.md>) |
| PicoPython 固件 | MicroPython 设备原语、资源联动、UART 事务与板端状态 | [固件架构](<../../firmware/docs/spec/pico-firmware.md>) |

## 进程与连接

```mermaid
flowchart LR
    DSH[DSH preset] -->|stdio| MCP[MCP 适配进程]
    PANEL[DSH 数据编辑面板] --> HOST[插件 Host 数据桥接]
    HOST -->|HTTP / WebSocket| SERVICE[共享上位机服务]
    GENERIC[通用 MCP 客户端] -->|stdio| MCP
    MCP -->|HTTP / WebSocket| SERVICE[共享上位机服务]
    VISION[C# 视觉软件] -->|HTTP / WebSocket| SERVICE
    CLI[管理命令] -->|HTTP / WebSocket| SERVICE
    SERVICE -->|AT1 独占连接| PICO[Pico / MicroPython]
    PICO -->|UART0| B1[电机板 1]
    PICO -->|UART1| B2[电机板 2]
    PICO -->|PWM| VALVE[舵机阀门]
    SERVICE --> STORE[独立运行目录]
```

MCP 适配进程负责工具协议与服务连接。共享服务的生命周期独立于 MCP 会话和 preset 挂载，设备串口由服务独占。

Pico 与共享服务一对一连接。Pico 执行整数脉冲设备原语；实验动作、物理量换算、标定版本和液量预算由共享服务负责。C# 流速与时长适配按既定后续范围处理。

## 跨组件契约

| 契约 | 参与方 | 权威文档 |
|---|---|---|
| 计划输入与液量 | MCP、共享服务、视觉客户端 | [计划输入契约](<plan-contract.md>) |
| 布局、药品与来源库存 | DSH 面板、CLI、MCP、共享服务 | [数据契约](<lab-data.md>) |
| 视觉项目与结果 | MCP、共享服务、C# | [项目契约](<vision-projects.md>) |
| 数值、单位与量化 | 计划客户端、共享服务及设备适配 | [数值契约](<numeric-contract.md>) |
| 本机身份与权限 | MCP、共享服务、视觉和管理客户端 | [客户端权限](<client-access.md>) |
| HTTP、视觉 WS 与错误结构 | 本机客户端与共享服务 | [客户端 API](<client-api.md>) |
| 请求标识、状态版本与事件恢复 | 本机客户端与共享服务 | [请求一致性](<request-consistency.md>) |
| 运行目录、地址发现和启动协作 | 本机客户端与共享服务 | [服务发现](<service-discovery.md>) |
| 原语、连续编号和同步握手 | 共享服务与 Pico | [AT1 协议](<pico-protocol.md>) |
| 正常与故障交互 | 共享服务、日志与 Pico | [执行时序](<pico-execution-sequences.md>) |

任务状态、动作类、日志和液路维护等内部设计归共享服务。硬件资源、固件类结构和驱动证据归固件。bundle、MCP 适配与资源定位归 DSH 插件。

## 集成与验证

- 并发客户端只能连接一个持锁服务，串口只有一个所有者。
- MCP 会话退出与同步等待断线不取消已受理任务。
- 本机客户端遵守用途权限、实例绑定、版本检查及快照恢复规则。
- 服务重启后原未结束任务标为 interrupted，设备命令不自动重放。
- AT1 的连续编号、登记确认、主动同步和停止等待边界按协议验证。
- 正式 bundle 在安装目录中加载服务和原生依赖。

无启动标识的 AT1 方案以端到端有序、无已交付字节重放和可靠同步屏障为前提。软复位、硬复位及握手中再次复位须通过目标运行时验证。

控制板完成、停止、机械范围、脉冲量化与实际液量继续实机验收。组件验证清单及未决参数由对应规格维护。

## 待细化接口

视觉会话、分段预算与 C# 兼容使用[视觉协作](<vision-collaboration.md>)和[泵接口兼容](<csharp-pump-compatibility.md>)。人工核对使用[核对契约](<reconciliation.md>)。配置、初始化与资源上限见[服务配置](<../../shared-service/docs/spec/configuration.md>)。工程结构、构建与升级见[工程交付](<engineering-delivery.md>)，平台锁与文件发布见[Windows 适配](<../../shared-service/docs/spec/windows-platform.md>)。AT1 操作矩阵、受控 ABORT、故障 HALT、异步结果和存储故障停止见[停止契约](<at1-control.md>)。硬件反馈与期限仍需实测，能力按验证状态开放。
