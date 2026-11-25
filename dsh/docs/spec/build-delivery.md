# DSH 插件构建与交付

## 包与入口

上位机发布一个名为 agent-titration 的 ESM npm 包，通过本地 tgz 安装。包包含 DSH Host 插件、Client 面板、preset、skill、MCP 入口、管理命令与共享服务。共同构建规则见[工程交付](<../../../docs/spec/engineering-delivery.md>)。

以下为发布包的固定入口：

| 用途 | 入口 |
|---|---|
| Host 插件 exports["."] | ./dist/dsh/bundle/index.js |
| Client exports["./client"] | ./dist/dsh/client.js |
| 共享服务 exports["./service"] | ./dist/shared-service/src/service/main.js |
| MCP exports["./mcp"] 与 agent-titration-mcp 命令 | ./dist/dsh/src/mcp/stdio.js |
| 管理入口 exports["./cli"] 与 agent-titration 命令 | ./dist/shared-service/src/cli.js |
| 公共传输类型 exports["./contracts"] | ./dist/contracts/src/index.js 及声明 |
| 安装清单 exports["./package.json"] | ./package.json |
| DSH bundle patch | ./dsh/cordis.patch.yml |
| preset | ./dsh/presets/agent-titration.yml，稳定标识 agent-titration 与 agent-titration-operations |
| 规划 skill | ./dsh/skills/at-lab/SKILL.md |
| 插件显示名称 | AgentTitration |
| 显示资源 | locale/en.json、locale/zh.json 与 icon.svg |

入口仅在直接运行时启动对应进程。导入公共类型、Host 插件或管理模块不打开串口，不初始化运行数据。设备服务只通过明确的发现与启动流程运行。

## Manifest 与插件装配

包声明 dsh.bundle.patch、dsh.client.platform=web 与 Client 导出。Host 注册独立 labData 应用服务；Client 注入侧栏入口及 main 面板。组件职责遵守[插件架构](<architecture.md>)。

DSH 运行时包和 React 作为宿主提供的 peer 依赖，不随业务包复制第二套运行时。peer 范围只声明已通过实际安装验收的版本；开发依赖与生成器匹配同一 DSH 基线。

Client 的 React 从 DSH 模块表取得。非基线运行时导入在 dsh.client.external 中显式声明。Host 注入、Client 注入与模块 external 分别按实际契约声明。

Client 入口按目标 DSH 的 ModuleLoader 约定注册 `agent-titration` 工厂。构建将业务代码和本包生成的 Remote 描述打入浏览器产物，React 和 JSX runtime 由宿主提供。工厂挂载时通过 `remote.$mount` 注册 `labData` 描述，随后通过 locale、layout 和 sidebar 提供的插槽接入页面。卸载时释放本次注册。Client 构建产物执行时只注册懒加载工厂。组件、样式和订阅在插件生命周期内创建并释放。Client 及其传输类型不导入 Node、串口、Koffi 或凭据实现。

## Remote 与公共类型

构建使用与 DSH 0.2.0-rc.2 配套的官方 Typert 生成器，从带 `Remote` 标记的 Host 方法与已公开的参数、结果类型生成 `./typert` 和 `./remote`。前者供 Host 注册反射与校验器，后者供 Client 注册方法及使用类型声明。公开参数与结果类型由 `./panel-types` 导出。生成器要求按 `packages` 和 Host 工程引用分析源码，构建在临时工作区装配当前项目和 SDK 的声明，产物位于包内 `lib`，随本地 tgz 安装。

面板公开类型按传输边界定义。输入沿用各操作的业务 Schema。结果保留 HTTP 状态、关联信息、请求标识、业务数据、错误和字段路径。业务数据和错误详情使用 contracts 的 JSON 值类型，界面按对应操作的响应 Schema 读取数据。导出成功时另有原生字节字段。Host 实现必须能直接赋值给这些公开类型，构建与安装验收分别检查类型和往返内容。

业务传输类型引用 contracts。已有及后续新增的 DSH TypeScript 代码遵守[枚举与静态分派规格](<../../../docs/spec/typescript-domain-model.md>)。Remote 编码和宿主注册遵守目标 SDK，不能仅凭 TypeScript 类型断言替代协议校验。构建检查生成结果与公开方法一致；安装验收实际调用 query、previewChanges、commitChanges、previewImport、commitImport 与 exportData。

无会话面板直接访问本插件的应用服务。Agent 工具与面板调用相同业务操作，授权来源和服务版本检查遵守[编辑面板规格](<lab-data-panel.md>)。

## preset 与 skill

bundle 按序应用 Host 补丁和 `dsh/presets/agent-titration.yml`。后者向 DSH 注册用于规划的 `agent-titration` 和用于实验操作的 `agent-titration-operations`，规划预设使用文件系统 skill 提供方发现安装包内的 `at-lab`，通过 DSH 的 skill 工具按需加载。MCP 服务名为 `at_lab`，DSH 以 `mcp__at_lab__` 前缀公布工具。规划预设的 MCP 连接隔离宿主的通用 MCP 资源发现服务。该会话的工具为四项实验工具和 skill 加载器，资源核对统一通过 get_planning_resources 完成。Host 数据服务归根作用域，实验工具和操作指南归所选 preset。

preset 启动 MCP 前核对 Host 进程使用 Node.js 24，使用 Host 的 `process.execPath` 及安装包的 `./mcp` 导出。运行目录取自 `AGENT_TITRATION_RUNTIME_DIRECTORY`，须为本机绝对路径；配置错误在装配实验连接时报告。参数按数组传递，工具调用超时设为 150 秒，覆盖同步实验等待上限和服务通信时间。通用 MCP 客户端可自行指定 Node.js、MCP 入口和运行目录。

安装包验收用 DSH Loader 解析实际补丁，通过 DSH 文件系统提供方读取 `at-lab` 正文，用 DSH MCP 客户端连接已安装的 stdio 服务。规划预设验证资源查询、预览、保存与读回，操作预设验证短等待模拟。卸载后检查实验工具注册已释放，使用独立客户端查询已受理任务。

规划 skill 以 `at-lab` 为名称，使用 DSH 文件系统 skill 的 `name`、`description` 元数据。正文按规划顺序说明如何核对资源、试算或保存并读回草稿；操作预设按工具契约维护资源和任务。工具、预算、库存和故障规则分别引用[工具契约](<mcp-tools.md>)、[预算与恢复](<../../../shared-service/docs/spec/titration-budget-and-resume.md>)、[现场数据](<../../../docs/spec/lab-data.md>)和[人工核对](<../../../docs/spec/reconciliation.md>)。发布包保留这四份参考及 skill 的相对路径。

离线包验收从安装目录读取 skill、校验名称和参考文件，并用已安装的 MCP 入口执行指南中的短等待预览与模拟示例。DSH 会话中的发现和加载随 preset 安装验收。

preset 卸载和 MCP 连接关闭只释放客户端资源。已受理任务继续由共享服务执行，遵守[生命周期约束](<../intent/001-dsh-plugin.md#会话与任务>)。

## 依赖随包发布

发布包包含编译后的运行代码、公共 Schema、配置模板、操作资源与业务运行依赖。Fastify、WS、校验、串口、XLSX 和 Win32 适配的依赖闭包按发布清单收集。

串口 bindings 与 Koffi 的 Windows x64 原生文件保留原有可加载路径。构建检查依赖实际来自包目录，不从开发目录、全局模块或当前 DSH 的偶然依赖补齐。

项目构建在发布前完成。tgz 安装不执行项目编译或现场 C++ 编译；选用包内预编译原生模块的分发路径。安装器若报告依赖脚本需求，需明确处理并重新验收，不能把依赖可加载当作安装已通过。

首版允许 DSH 安装器联网解析依赖。安装完成后，共享服务、MCP 和本机实验操作支持离线；C#、模型及实验运行数据由本机部署。

## 包验收

包验收从新目录解压或安装 tgz，再启动服务、MCP 和 CLI。检查环境不提供源码目录和全局业务依赖。

- npm pack 清单包含全部导出入口、Client、preset、skill、locale 与模板。
- Node.js 24 可加载包内串口和 Koffi 原生模块。
- 服务查询、模拟计划、MCP stdio 和管理命令可用。
- 多客户端并发启动后只存在一个目录所有者和设备所有者。
- MCP 连接关闭后，已有任务继续由服务处理。
- 安装完成后断网，本机查询和模拟执行仍可用。

操作步骤见[本地安装与验证](../impl/local-package-installation.md)。DSH 安装验收另行确认 preset、skill、MCP、无会话面板及 Remote 可用。面板检查明暗主题、键盘操作和卸载后的订阅释放。资源定位全部从已安装包目录完成。

当前 DSH 的安装替换可能要求重启；以安装器结果和实际加载验证为依据。首版升级在任务处置完成、服务退出后实施，见[升级与回退](<../../../docs/spec/engineering-delivery.md#升级与回退>)。
