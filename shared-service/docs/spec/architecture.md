# 共享上位机服务架构

## 范围与技术栈

独立设备服务持有 Pico 串口，MCP、C# 视觉软件和管理客户端经本机接口访问。需求依据见[共享服务目标](<../intent/001-shared-device-service.md>)，跨组件边界见[系统架构](<../../../docs/spec/architecture.md>)。

| 项目 | 当前选择 |
|---|---|
| 语言与运行时 | TypeScript、Node.js 24 |
| 包组织 | 与 MCP 入口共同属于 1 个 npm 包 |
| HTTP 框架 | Fastify |
| 接口结构与校验 | TypeBox 定义 JSON Schema 和静态类型，Ajv 校验输入 |
| 测试框架 | Vitest |
| 串口组件 | serialport，版本由上位机依赖锁定 |
| 本机通信 | 环回 HTTP + WebSocket |
| 存储 | JSONL 日志与权威恢复基线，JSON 快照作为缓存 |
| 目标系统 | Windows 10/11，原生模块验证目前覆盖 Windows x64 |

首版仅支持 Node.js 24。安装验收检查 DSH 实际使用的运行时及原生模块装载结果。

接口结构以同一套 JSON Schema 维护，供请求校验、接口文档和类型定义使用。Fastify 与 Ajv 遵守[严格数值输入](<../../../docs/spec/numeric-contract.md>)，不自动转换类型、删除未知字段或补入缺省值后受理。明确允许的缺省值由应用层按契约处理。预算、库存与状态迁移仍由领域规则校验。

npm 管理依赖，tsc 构建 Node 入口。工程布局、Schema 生成、构建命令与分层验收见[工程交付](<../../../docs/spec/engineering-delivery.md>)。

## 内部模块

以下名称表示 TypeScript 包内的模块职责。源码前缀为 shared-service/src，构建入口与目录见[工程交付](<../../../docs/spec/engineering-delivery.md#源码边界>)。

| 模块 | 职责 |
|---|---|
| `domain/` | 动作描述、计划、进度、校验规则和领域错误 |
| `application/` | 动作类、执行器、暂停恢复和命令调度 |
| `ports/` | 设备、存储、布局和视觉协作接口 |
| `infrastructure/` | 原生命令类、串口、JSON 序列化、XLSX 导入导出及视觉进程适配 |
| `service/` | HTTP、WebSocket、认证和服务生命周期 |
| `cli/` | 启动、诊断、重载和任务管理 |
| `tests/` | 自动测试与模拟客户端 |

`domain/` 只依赖领域数据。`application/` 通过 `ports/` 调用外部能力，`infrastructure/` 提供对应适配。入口装配依赖，MCP 与 HTTP 调用同一套应用服务。

## 服务生命周期与本机接口

服务进程独立于 MCP 适配进程。单个 stdio 连接关闭后，服务继续执行任务。无客户端且无未结束任务时，服务可退出。

运行目录由用户指定，目录锁与设备独占权分别管理。内部布局和启动顺序见[运行目录](<runtime-and-discovery.md>)；客户端的地址发现与启动协作见[服务发现契约](<../../../docs/spec/service-discovery.md>)。

HTTP 负责实验提交、状态查询和任务管理。视觉有限体积、受控急刹、原生命令和协作上报使用双向 WS。路由和响应见[客户端 API](<../../../docs/spec/client-api.md>)。认证、去重与重连分别遵守[客户端权限](<../../../docs/spec/client-access.md>)和[请求一致性](<../../../docs/spec/request-consistency.md>)。

Windows 通过 Koffi 建立目录锁、设备实例身份和设备互斥，专用文件 Worker 使用 Node.js 文件接口执行读取、追加与发布。接口与验收见[Windows 平台适配](<windows-platform.md>)。运行数据恢复失败时，保留故障依据并关闭设备动作受理。

## 配置与布局快照

每个新任务提交前读取当前配置和已提交的 JSON 布局、药品数据，校验后固定任务快照。来源库存由服务实时维护，库存预留与扣减进入统一业务提交。

配置手动重载采用同一校验流程。校验失败保留有效配置，新任务拒绝无效输入。布局、药品和库存修改通过[数据接口](<../../../docs/spec/lab-data.md>)提交，XLSX 仅作导入导出。运行任务的固定快照保持原值。

串口和设备连接参数在设备空闲后应用。需要切换连接的任务等待新连接配置生效，计划与连接配置保持一致。

## 动作与设备调度

实验动作与原生命令使用独立的继承体系，通过注册表选择子类。动作按显式进度产出执行单元，由统一执行器调度并提交结果。类职责见[命令模型](<command-and-task-lifecycle.md>)。

普通设备单元是原语或显式并行组，组间 FIFO、默认串行。跨板组合与同板双泵组合分别依据 CAPS 和成员前提受理。模拟能力范围见[模拟器](<simulated-device.md#查询与能力>)。全部成员成功且结果刷盘后才推进动作，具体阶段见[动作行为](<command-and-task-lifecycle.md>)。

队列保存未编号描述，发送提交点计算待登记编号。每次只有一个待登记确认请求，A 明确后才提交下一编号。查询、PING、受控 ABORT 与故障 HALT 经过控制分派，编号与停止等待遵守[AT1 协议](<../../../docs/spec/pico-protocol.md>)和[停止契约](<../../../docs/spec/at1-control.md>)。

服务保存标定版本，将物理量换算为整数脉冲和原始速度字段。SYNC 后重新取得状态与版本，日志使用通信纪元区分回调和记录。交互见[执行时序](<../../../docs/spec/pico-execution-sequences.md>)。

## 计划、任务与视觉

外部动作格式、初始液量、滴定预算和人工修订遵守[计划输入契约](<../../../docs/spec/plan-contract.md>)。输入转换后由应用服务统一校验。

同步等待与异步受理均创建服务端任务。模拟模式使用独立的硬件适配器，复用同一计划校验和任务编排。模拟结果只用于软件验证。

暂停、取消和恢复见[任务生命周期](<command-and-task-lifecycle.md>)。液路状态由服务统一维护，前置清洗见[液路状态](<liquid-path-and-cleaning.md>)。

视觉应用的就绪、启动、异常与失联由[视觉协作规格](<vision-execution.md>)定义。共享服务与 Pico 失联遵守固件保活与原期限。

C# 通过有限体积请求控制连续加液。服务按已确认的设备事实结算并返回名义量，补取和停止分别披露对应阶段。具体规则见[视觉协作](<../../../docs/spec/vision-collaboration.md>)与[C# 兼容](<../../../docs/spec/csharp-pump-compatibility.md>)。

## 持久化与恢复

JSONL 是权威恢复依据。业务操作和人工查询先保存发送意图，再发设备命令。服务定时保活按窗口刷盘。设备事实保存后，确认量、预算、液路和进度统一提交。结构与诊断见[执行记录](<persistence-and-recovery.md>)。JSON 快照用于加快读取。

日志按本地日期分段，全局序号确定顺序。已结束且无未解决问题的详情默认保留 90 天；清理前先提交权威恢复基线，并继续保留任务最小摘要。

尾部不完整记录隔离后从已验证前缀恢复，中间损坏阻止真实执行。服务重启后原未结束任务标为 interrupted，现场状态重新核对。核对支持人工余液声明，全部故障影响完成后原锁定任务进入 failed。细节见[持久化](<persistence-and-recovery.md>)和[人工核对](<../../../docs/spec/reconciliation.md>)。

## 组件契约

[服务数据与端口](<service-contracts.md>)定义身份、任务状态和提交回执。[错误类型与开放边界](<error-code-boundaries.md>)区分内部错误与外部错误。模拟和实机分别按[设备软件模型](<simulated-device.md>)和[固件契约](<../../../firmware/docs/spec/pico-firmware.md>)验证。
