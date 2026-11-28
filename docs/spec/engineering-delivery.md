# 工程结构、构建与交付

## 当前选择

上位机使用 Node.js 24 与 Windows 10/11 x64。共享服务、管理命令和 MCP 入口由 `agent-titration` npm 包交付。TypeScript 使用严格模式、ESM 与 NodeNext，运行依赖由锁文件固定。DSH Host、Remote 与面板使用[插件构建契约](<../../dsh/docs/spec/build-delivery.md>)。固件以 Pico / Pico H 和 MicroPython 1.24.1 为目标，采用[独立部署包](<../../firmware/docs/spec/build-deployment.md>)。

## 源码边界

| 路径 | 职责 |
|---|---|
| `contracts/src/` | 公开协议、配置与记录 Schema、传输类型、序列化约束 |
| `shared-service/src/` | `domain`、`application`、`ports`、`infrastructure` 与 `service`，管理命令入口为 `cli.ts` |
| `dsh/src/mcp/` | DSH 的 stdio MCP 入口与服务适配 |
| `firmware/docs/` | 固件目标、架构与部署契约，模块设计见[固件架构](<../../firmware/docs/spec/pico-firmware.md>) |
| `scripts/`、`tooling/` | 构建、生成、代码检查与安装包验收 |
| `tests/`、组件的 `tests/` | 公共契约与工具测试，组件行为及集成测试 |
| `dist/` | 本地构建产物，发布前生成 |

领域规则维护在共享服务。应用层通过端口访问外部能力，入口装配依赖。浏览器客户端通过 DSH Host 访问服务，串口、凭据存储与 Win32 适配由共享服务持有。

## Schema 与类型生成

以 TypeBox 定义公共 JSON Schema 和类型。各入口拒绝额外字段、错误类型与越界数值，应用层按契约应用允许的默认值。枚举、判别联合及错误边界见[TypeScript 领域模型](<typescript-domain-model.md>)，计量与序列化见[数值契约](<numeric-contract.md>)。

`dist/contracts/schemas.json` 包含 `schema_version: 1` 与 `schemas` 字典。生成前验证各公开 Schema，保持定义、名称顺序和两空格缩进。DSH Remote 注册和浏览器加载另按插件构建验收。

## 构建与发布命令

| 命令 | 职责 |
|---|---|
| `npm ci` | 安装项目锁定的依赖 |
| `npm ci --prefix tooling/lint --ignore-scripts` | 安装独立的圈复杂度检查工具 |
| `npm run typecheck` | 检查项目源码和测试的 TypeScript 类型 |
| `npm run build` | 构建上位机 Node 入口、DSH Remote 与浏览器面板 |
| `npm run generate` | 执行项目构建并生成公共 Schema |
| `npm run lint` | 检查类型用法、枚举、依赖方向和圈复杂度 |
| `npm run test` | 运行 Vitest 套件 |
| `npm run test:lint` | 验证圈复杂度工具规则 |
| `npm run test:package` | 在独立目录验收 npm 包 |
| `npm pack` | 打包已构建的 `agent-titration` |

安装方通过 `agent-titration/cli` 和 `agent-titration/mcp` 导入 `runCli`、`runMcp`，对应 npm 命令执行同一模块。`agent-titration/contracts` 发布协议值、Schema 与类型声明。插件可解析 `agent-titration/package.json` 定位已安装资源。模块与命令的路径见[发布包入口](<../../dsh/docs/spec/build-delivery.md#包与入口>)。

`agent-titration/service` 提供 `runService(runtime, signal)`。调用方显式传入运行目录与停止信号，取得公开的 `RuntimeServiceResult`。直接运行该模块使用 `--runtime` 及 `service run` 的参数、输出和退出码。导入模块只加载定义。Windows x64 安装验收从独立目录按包名导入各入口，验证启动、目录占用、任务执行与退出。串口与 Koffi 原生依赖随包保留为磁盘文件，离线安装禁用安装脚本。提交源码、锁文件、Schema 定义与验证样例。

## 源码与文档维护

类型依赖导出读取工作树中的共享服务、公共契约和 MCP 源码，生成带当前 Git 提交号的 JSON。结果包含类型声明、源码位置和静态关系，写入构建产物目录。文档链接检查覆盖四个组件文档根目录中的 Markdown，核对本地相对路径和 Markdown 标题锚点，报告出错的文档与行号。两项工具均可从仓库根目录独立运行。

## 圈复杂度

采用 ESLint classic 圈复杂度。生产 TypeScript 与 lint 工具按函数检查。

| 圈复杂度 | 处理 |
|---|---|
| ≤ 10 | 通过 |
| 11–20 | 警告，优先按职责拆分 |
| > 20 | 错误，阻止检查通过 |

豁免按文件和稳定函数身份核对，记录允许上限与原因。降低至 20 以内或删除函数后清理对应条目。新函数独立检查。ESLint parser 与项目编译器分别安装。

## 测试层次

| 层次 | 验证内容 |
|---|---|
| 领域与契约 | 九类动作、量化、预算、库存、版本冲突及输入 |
| 模拟与故障 | HTTP、WS、MCP、视觉、设备传输、超时、停止和恢复 |
| Windows 平台 | 目录身份、独占、后台进程、原子发布及异常退出 |
| 分发 | 独立目录安装包与 DSH 插件加载 |
| 板端与实机 | MicroPython、UART、停止计数、机械边界及实际液量 |

模拟与实机共用设备端口。每项实机能力按目标设备验证并记录结果。

## 发布与版本

上位机 0.2.0 提供 DSH 安装包、WorkBuddy 单专家 ZIP 和 Windows x64 独立共享服务 ZIP。三个包和 MCP 握手使用同一软件版本。独立包内置 Node.js 24、运行依赖、管理 CLI 和 stdio MCP 入口。专家复用 at-lab 指南，通过本地 MCP 连接操作者指定的运行目录。现场清单、凭据和实验数据由目标机管理。

上位机分发使用 `npm run test:package -- --dsh-host <已安装 DSH 的 package.json 绝对路径> --release`。命令从当前提交构建代码和公共 Schema，打包一次，在独立目录离线安装该 tgz，通过安装生成的 `agent-titration.cmd` 查询服务状态，通过 `agent-titration-mcp.cmd` 完成 stdio 握手和工具调用，并运行 DSH Host 验收。构建与验收输入须与提交一致。通过后将同一份 tgz 和发布清单共同保存到 `artifacts/releases/` 的独立目录，命令输出该目录。

发布清单记录包名与版本、Git 提交、构建系统与工具版本、Node.js 运行时范围、实际 DSH 版本、API、AT1 和权威记录格式版本，以及该 tgz 的文件名、字节数与 SHA-256。验收范围分项列出本次实际运行的安装、模拟服务、命令入口、DSH 注册与面板测试。桌面显示及实机验收各自记录实测结果。固件源码 ZIP 使用独立产物清单，C# 程序与模型独立部署。

## 升级与回退

升级前结束任务、结算在途操作，并按[人工核对](<reconciliation.md>)处理未知设备影响。关闭服务并确认独占权释放，备份运行目录和当前版本清单后替换上位机包或部署固件。重新启动时校验版本、配置、凭据和记录格式，按设备条件重建参考与运动许可。

记录格式转换采用[显式迁移](<../../shared-service/docs/spec/persistence-and-recovery.md>)。回退时使用与目标构建对应的配置和记录备份。固件回退见[部署规格](<../../firmware/docs/spec/build-deployment.md>)。运行数据与物理状态分别核对。
