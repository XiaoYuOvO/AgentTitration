# DSH 插件架构

## 范围与交付

DSH 插件装配 preset、skill、MCP 适配入口、布局与药品编辑面板，以及同包共享服务。需求见[插件目标](<../intent/001-dsh-plugin.md>)，系统职责见[跨组件架构](<../../../docs/spec/architecture.md>)。

DSH 插件与共享服务使用 1 个 npm 包。发布物是包含编译后 MCP、设备服务、管理入口和运行依赖的本地 `.tgz`。

## 模块职责

| 包内模块或资源 | 职责 |
|---|---|
| `mcp/` | MCP 工具、输入转换、同步等待与结果转换 |
| `bundle/` | DSH 接入、Host 数据桥接及包内资源定位 |
| `client/` | 实验计划、布局与药品数据编辑面板 |
| `skills/` | 随包发布的操作指引 |
| `presets/` | MCP 入口与操作指引配置 |

共享服务的领域、任务、串口和存储模块归[服务架构](<../../../shared-service/docs/spec/architecture.md>)维护。preset 挂载和卸载不控制已受理实验的生命周期。

## MCP 与共享服务连接

MCP 适配器通过 stdio 面向 DSH 或通用 MCP 客户端，通过 HTTP、WebSocket 访问共享服务。串口由服务独占。

适配器根据用户配置的运行目录发现或请求启动服务。地址、实例和身份校验遵守[服务发现](<../../../docs/spec/service-discovery.md>)及[客户端权限](<../../../docs/spec/client-access.md>)。

写请求、任务版本与事件重连遵守[请求一致性契约](<../../../docs/spec/request-consistency.md>)。等待超时或连接断开后，适配器保存可查询的任务标识。

## 工具与等待模式

工具清单、参数、JSON 文本结果和等待模式见[工具契约](<mcp-tools.md>)。HTTP 与视觉 WS 的共同接口见[客户端 API](<../../../docs/spec/client-api.md>)。

execute_moves 把动作对象数组和初始液量参数转换为服务请求。输入与预算使用[计划契约](<../../../docs/spec/plan-contract.md>)，数值和量化使用[数值契约](<../../../docs/spec/numeric-contract.md>)。计划校验与编排调用服务能力。

同步模式等待至暂停、终态或上限，异步模式立即返回受理信息。两种模式都依赖服务端任务，取消、暂停和恢复使用明确管理请求。任务限制见[生命周期规格](<../../../shared-service/docs/spec/command-and-task-lifecycle.md>)。

## 实验计划与资源面板

实验计划草稿归 DSH 插件，按[计划工作区](plan-workspace.md)在 Host 与 MCP 间共享。

面板在 sidebar.panellist 注册独立入口，main 使用同名唯一 key。当前 DSH 已提供这两个 root 作用域插槽，无需绑定某个聊天会话。

Client 以 React 组件显示服务数据，Host 桥接连接同一运行目录下的共享服务。面板、CLI 与 Agent 共用[数据编辑与库存规则](<../../../docs/spec/lab-data.md>)，不在 Client 复制库存扣减或覆盖运行 JSON。

样式使用 Harness 主题 token，文本使用 locale。面板操作与 Agent 工具调用同一 Host 应用操作，再由共享服务校验权限、版本和运行条件。

Host 桥接、面板字段与验收见[编辑面板规格](<lab-data-panel.md>)。Remote 生成与包入口见[插件交付](<build-delivery.md>)。

## 运行时与资源打包

DSH 入口使用 Host 的 `process.execPath`，启动前检查 Node.js 24。通用 MCP 客户端显式配置 Node.js 路径。Host 版本不满足时需升级 DSH 或指定兼容运行时，实际入口与原生模块须通过安装验收。

原生 `.node` 文件作为磁盘文件随包发布。安装测试需确认依赖来自安装包，测试环境独立于源码目录和全局依赖。

Windows x64 安装验收须从离线包加载串口模块及其原生依赖。正式 bundle 另需验证 DSH 安装与启用流程。参见[交付与验收](build-delivery.md)。

## 验证与待定内容

- 本地 `.tgz` 可安装并启用，preset、skill 与 MCP 工具可用。
- 安装后的 MCP 入口能发现或启动共享服务。
- 多个 MCP 会话使用同一设备服务，退出单个会话后任务继续。
- 同步等待断线不触发任务取消或设备命令重放。
- 资源路径、Node.js 运行时和原生依赖在实际 DSH 环境有效。

包名 agent-titration、导出入口、preset agent-titration、skill、构建和安装验收见[插件交付](<build-delivery.md>)。首版允许联网安装，安装后的本机设备运行支持离线。升级在任务处置完成、服务退出后实施。
