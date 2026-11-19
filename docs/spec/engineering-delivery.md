# 工程结构、构建与交付

## 当前选择

DSH 插件、MCP 入口、管理命令和共享服务使用一个 npm 包，包名为 agent-titration。源码按组件目录分开，根目录维护依赖与构建。固件独立生成源码部署包。

| 项目 | 方案 |
|---|---|
| 上位机运行时 | Node.js 24，Windows 10/11 x64 |
| 依赖管理 | npm，提交 package-lock.json，构建使用 npm ci |
| Node 模块 | TypeScript 严格模式，ESM，NodeNext 模块解析 |
| 服务技术栈 | Fastify、TypeBox/Ajv、Vitest，见[服务架构](<../../shared-service/docs/spec/architecture.md>) |
| Node 构建 | tsc 生成 JavaScript 与声明，保留运行依赖的磁盘加载 |
| DSH Client 构建 | tsdown 生成符合 DSH 懒加载工厂契约的浏览器产物 |
| 固件 | Pico / Pico H（RP2040），MicroPython 1.24.1 |
| 安装条件 | 允许联网安装，安装后的本机设备运行支持离线 |
| 升级方式 | 任务处置完成后停机升级 |

TypeScript、框架及构建工具的精确版本由工程建立时的锁文件固定。依赖升级需重新执行受影响的兼容与发布检查。DSH 接入以 0.2.0-rc.2 为首个适配基线，兼容声明以实际安装验收为依据。

## 源码边界

以下为目标结构：

```text
<repo>/
  package.json
  package-lock.json
  tsconfig*.json
  scripts/                    构建、生成与发布检查
  contracts/                  跨入口 JSON Schema、传输类型与协议样例
  dsh/
    src/
      bundle/                 Host 插件与数据桥接
      client/                 React 面板
      mcp/                    stdio 适配入口
    presets/
    skills/
    locale/
    docs/
  shared-service/
    src/
      domain/
      application/
      ports/
      infrastructure/
      service/
      cli/
    tests/
    docs/
  firmware/
    main.py
    app/
    protocol/
    drivers/
    devices/
    commands/
    config/
    tools/
    tests/
    docs/
  dist/                       上位机构建产物
  artifacts/                  发布包与验收记录
```

正式固件模块名遵守[固件架构](<../../firmware/docs/spec/pico-firmware.md#模块规划>)。组件目录表达职责，不拆为多个 npm 发布包。

contracts 只保存跨入口的数据结构、编解码规则和样例。预算、库存、任务迁移和动作推进由共享服务维护。Client 不导入串口、凭据存储或 Win32 适配。

动作类与原生命令类遵守[命令模型](<../../shared-service/docs/spec/command-model.md>)。依赖从入口装配；领域层保持纯数据与规则，应用层通过端口访问外部能力。

## Schema 与类型生成

TypeBox 定义公共 API、计划、项目及数据编辑的 JSON Schema。闭合类别由原生枚举定义，Schema 引用精确成员或显式子集，类型从定义推导。枚举、静态处理器、错误开放边界和 lint 遵守[TypeScript 领域模型](<typescript-domain-model.md>)，避免在 HTTP、MCP 与面板分别维护字段。

- 各入口按相同契约拒绝未知字段、错误类型与越界数值。
- 明确允许的缺省值由应用层处理，校验器不隐式改写输入。
- HTTP 文档从路由 Schema 生成；WS 消息提供类型与可校验样例。
- MCP 工具 Schema 适配同一输入定义，工具名称与返回格式遵守[工具契约](<../../dsh/docs/spec/mcp-tools.md>)。
- DSH Remote 使用目标 SDK 的生成契约，业务参数复用公共传输类型。
- 领域校验负责库存、预算、引用、权限和状态前置条件。

十进制输入、整数范围、脉冲与名义量遵守[数值契约](<numeric-contract.md>)。JSON 安全整数以外的内部数值通过规定的文本形式序列化，不直接写入 BigInt。

DSH生成物与公共Schema均在构建阶段产生并检查。公开Schema保持定义原值；汇总文件保留schema_version=1、schemas字典、名称顺序及两空格缩进。生成器先验证全部Schema，再逐根序列化并写入文件，避免将整个汇总转换为单个V8字符串；小型等价用例核对原格式及逐根写入顺序。普通TypeScript转译通过，不能替代Remote注册和浏览器加载验收。

## 构建与发布命令

以下为工程实现必须提供的命令接口：

| 命令 | 职责 |
|---|---|
| npm ci | 按锁文件安装开发与构建依赖 |
| npm run generate | 生成公共 Schema、接口文档与 DSH Remote 产物 |
| npm run typecheck | 检查 Node、Host、Client 的独立类型边界 |
| npm run lint | 检查代码、依赖方向与导入边界 |
| npm test | 执行 Vitest 领域、契约与模拟集成测试 |
| npm run test:platform | 执行 Windows 原生锁、进程、路径与文件发布测试 |
| npm run build | 生成全部上位机入口、Client 及包内静态资源 |
| npm run test:package | 在独立目录验收 tgz 内容、依赖与入口 |
| npm run build:firmware | 生成固件源码 ZIP、版本清单与部署说明 |
| npm run verify:release | 汇总软件检查、包检查和明确的实机验收状态 |
| npm pack | 生成 agent-titration 的本地 tgz |

构建输出与发布产物不进入源码提交。锁文件、配置模板、Schema 定义和测试样例进入源码提交。发布检查使用已构建产物，安装阶段不重新编译项目代码。

M1 提供 Node 类型检查、Vitest、Node 构建、公共 Schema 生成、依赖方向检查及已实现入口的验收命令。M1 的 tgz 包含编译后的共享服务、CLI、MCP、公共 Schema 和随包运行依赖。`agent-titration` 指向 `dist/shared-service/src/cli.js`，`agent-titration-mcp` 指向 `dist/dsh/src/mcp/stdio.js`。M2 的 DSH Remote、Host、Client 及完整资源遵循[插件交付](<../../dsh/docs/spec/build-delivery.md>)。

`npm run test:package` 在 Windows x64 的新临时目录安装 tgz，使用离线模式及禁用安装脚本。验收检查包内串口、Koffi 和两个命令入口，通过已安装 CLI 初始化并启动临时模拟服务。独立 MCP 进程完成等待任务，已安装 CLI 查询同一结果。退出服务并释放目录后清理临时安装。

M1 测试使用 Vitest，测试文件位于各角色负责目录。工程配置使用严格 TypeScript、ESM 和 NodeNext。源码导入带 `.js` 扩展名，类型使用 `import type`。Node 与测试配置分别检查。构建输出位于 dist，缓存、node_modules 和 `.agent-worktrees` 不进入提交。

并行 worktree 的根目录依赖清单和锁文件由 A0 同步。各 worktree 使用自己的依赖目录与测试缓存，不共享可写 node_modules。npm 缓存可放在主工作区的忽略目录内；依赖安装由 A0 调度。

Node 构建与 Client 构建分别校验，Client 共享 DSH 提供的 React。串口和 Koffi 原生模块保留为磁盘文件。依赖随包发布的范围及 DSH peer 依赖见[插件交付](<../../dsh/docs/spec/build-delivery.md>)。

## 圈复杂度

ESLint 使用 classic 圈复杂度。函数初值为 1，分支、循环及短路逻辑等按官方 complexity 规则计数。

| 函数圈复杂度 | 处理 |
|---|---|
| 不超过 10 | 通过 |
| 大于 10 且不超过 20 | 警告，宜按职责拆分 |
| 大于 20 | 错误，阻止 lint 通过 |

检查覆盖 contracts、shared-service 和 DSH 的 TypeScript 生产源码，以及新增 ESLint 工具。测试夹具与生成物采用原有检查。根目录 ESLint flat config 明确配置两个阈值；上限规则复用官方 complexity 实现。

存量治理按[13 项重构方案](<../../shared-service/docs/spec/complexity-reduction.md>)清理硬超限函数。先删除有前提保证的冗余，再按阶段或领域拆分，以不超过 10 为目标，最高允许 20。完成后清空这 13 项许可；其余 43 个警告函数保持现状。

许可机制按文件和稳定函数身份匹配。每项许可记录复杂度上限及暂缓原因。新函数不能继承同文件的许可；许可函数的复杂度增长仍报错。降至 20 以内或删除函数后，必须清理失效许可。

项目编译继续使用 TypeScript 7。ESLint 与 TypeScript parser 使用独立开发工具包及兼容编译器，隔离 parser 的编译器 API 依赖。工具包锁定依赖版本。统一 lint 命令先运行现有类型、枚举和依赖检查，再运行 ESLint。

## 测试层次

| 层次 | 验证内容 |
|---|---|
| 领域与契约 | 9 类动作、量化边界、预算、库存、版本冲突与严格输入 |
| 模拟集成 | HTTP、WS、MCP、视觉模拟器、AT1 模拟器与持久化恢复 |
| 故障注入 | 登记丢失、迟到结果、断连、进程退出、刷盘失败与发布中断 |
| Windows 平台 | 并发启动、目录别名、设备锁、脱离进程、文件替换及异常退出 |
| 发布包 | 独立目录、无源码依赖、原生依赖来源、入口与资源完整性 |
| DSH 安装 | preset、skill、MCP、无会话面板、Remote 与资源释放 |
| 板端与实机 | MicroPython 1.24.1、UART 样本、停止计数、机械边界与实际液量 |

模拟接口和实机接口实现同一设备端口。测试时钟、串口帧、文件失败点和视觉消息可注入。模拟成功不标记为硬件能力已验证。

固件纯协议与调度测试可在 CPython 中运行。兼容性仍需在目标板的 MicroPython 1.24.1 验证，不能用 CPython 测试结果代替板端结果。

## 发布与版本

发布清单保存组件版本、Git 提交、构建环境、Node 与 MicroPython 范围、API/AT1/记录格式版本、文件哈希及验收状态。语义版本表示对外兼容变化，协议和记录格式使用各自版本。

同次集成交付关联上位机 tgz、固件源码 ZIP 与各自清单。C# 程序和模型独立部署，兼容接口与必要版本记入集成清单。

发布归档保存于发布产物中，仓库文档只描述当前方案。发布能力按验证范围标注；板级能力未验证时，正式服务维持对应能力关闭。

## 升级与回退

升级前必须完成或明确结束所有未结束任务，并结算在途操作。普通暂停不构成升级条件。未知设备影响需要先完成[人工核对](<reconciliation.md>)，使设备停止依据明确。

1. 关闭共享服务并确认目录与设备独占权已释放。
2. 备份已停止服务的运行目录和当前安装版本清单。
3. 替换插件包或部署固件。
4. 校验版本、配置、凭据和记录格式。
5. 启动新服务并重新建立设备参考与运动许可。

管理入口遇到仍持锁的旧服务时报告占用，不强制终止实验进程。DSH 替换包后是否需重启，以安装器结果为依据；共享服务切换仍遵守停机升级流程。

记录格式转换使用[显式迁移](<../../shared-service/docs/spec/persistence.md#格式迁移>)，普通启动不自动转换。回退前检查旧版本能否读取现有配置和记录；不兼容时停止回退，等待明确恢复方案。

固件回退遵守[部署规格](<../../firmware/docs/spec/build-deployment.md>)。上位机历史数据与板端物理状态分别核对，恢复旧包不恢复旧位置或自动续跑实验。
