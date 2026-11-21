# `docs/` 与 `shared-service/docs/` 只读审查报告

审查基准：[项目约定](<../AGENTS.md>)、7 份 `intent` 文档（[项目目标](<../docs/intent/project.md>)、[枚举与处理器要求](<../docs/intent/typescript-enums-and-dispatch.md>)、[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md>)、[Axis 要求](<../shared-service/docs/intent/002-axis-domain-model.md>)、[执行前置校验要求](<../shared-service/docs/intent/003-validated-execution-contexts.md>)、[原生分配范围](<../shared-service/docs/intent/004-native-allocation-scope.md>)、[内部错误码与开放边界](<../shared-service/docs/intent/005-error-code-boundaries.md>)）及当前源码实现。

审查对象覆盖 `docs/`（含 [文档导航](<../docs/README.md>)、2 份 `intent`、21 份 `spec`、5 份 `impl`）与 `shared-service/docs/`（5 份 `intent`、223 份 `spec`、215 份 `impl`），共计 472 份文件（其中 `spec`/`impl` 共 464 份）。

---

## 审查概览

三类问题在两个目录均有明显体现，`shared-service/docs/` 的文件拆分与分层混用尤为突出：

| 目录 | 文件数 | 总行数 / 字符数 | 篇幅分布与核心特征 | 量化异常指标 |
|---|---:|---:|---|---|
| `docs/spec/` | 21 | 3,810 行 / 133.1 KB | `<30` 行 0 份、`30–59` 行 1 份、`60–149` 行 9 份、`>=150` 行 11 份 | 含 `不` 639 次；“只/仅/保持…，不…”62 处；连珠“不…，不…”33 处；跨文件复制与同文件字段冲突并存 |
| `docs/impl/` | 5 | 163 行 / 10.5 KB | `<30` 行 2 份、`30–59` 行 3 份；篇幅克制 | 滞留历史 Schema 份数（`127` / `157`）与阶段验证流水 |
| `shared-service/docs/spec/` | 223 | 11,128 行 / 569.2 KB | `<30` 行 33 份、`30–59` 行 170 份（`91.0%` 不足 60 行） | **169 份**含 Vitest/`npm run`/`8 GiB` 命令，**173 份**含“最多 3 轮/第 1 轮”守则，**112 份**写死 `.ts`/`.mjs`/`src/`/`tests/` 路径，**53 份**含 `M1-G2`/“人工审查” |
| `shared-service/docs/impl/` | 215 | 6,596 行 / 392.0 KB | `<30` 行 106 份、`30–59` 行 106 份（`98.6%` 不足 60 行） | 在 220 份 `impl` 中，**169 份**记一次性测试计数，**52 份**记独立审查评语；冻结 **25 种**过期 Schema 数（`83`–`196`）与 **80 种** `lint` 警告数（`40`–`210`）；存在 7 处断链 |

---

## 一、偏离 Intent 与工作约定

### 1.1 架构与业务语义偏离 Intent

1. **7/9 实验动作绕过 `ActionCommand` 多态路由与统一执行器**
   - **依据**：[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L11-L19>) 规定 9 类动作分别拆为独立类并继承对应基类、通过多态路由执行，`move_list` 支持任意动作对象提交；[枚举与处理器要求](<../docs/intent/typescript-enums-and-dispatch.md#L92-L111>) 维持 `ActionCommand` 体系与 `ActionRegistry` 静态装配。
   - **现状**：[命令模型](<../shared-service/docs/spec/command-model.md#L44>) 与 [ActionRegistry 源码](<../shared-service/src/application/actions/action-registry.ts#L10-L15>) 仅装配 `WaitAction` 与 `UvAction`；其余 7 类动作拆成独立过程式 `*Driver` 与单动作 `SupportedPlan`（[服务驱动源码](<../shared-service/src/application/service-task-drivers.ts#L396-L407>)），并将开发期临时准入枚举 `SupportedPlan`（`single_water`、`single_add`、`single_clean`、`single_shake`、`single_dropwise`、`single_start`、`single_titrate`、`wait_water_sequence`）写入公开规格（[等待运行服务](<../shared-service/docs/spec/runtime-wait-service.md#L9>)、[单加水受理](<../shared-service/docs/spec/service-water.md#L5>)）。任意动作序列仍无法经统一执行器运行。

2. **滴定启动顺序与上层契约倒置，多条核心协作路径缺位或被窄化**
   - **项目交付与机械准备顺序倒置**：[视觉项目资源](<../docs/spec/vision-projects.md#L127>) 规定先交付项目并核对 C# 就绪回显，再检查目标位置、液路和相机条件；[滴定启动驱动](<../shared-service/docs/spec/titration-start-driver.md#L3-L5>) 与 [滴定视觉会话](<../shared-service/docs/spec/titration-vision-session.md#L5-L13>) 先完成取液（扣减库存）和目标管下针切阀，之后才创建视觉会话并交付项目。
   - **后置清洗被写死为零次**：[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L108>) 要求动作指定的 `post_clean_count` 保持有效；[单滴定受理](<../shared-service/docs/spec/service-titration.md#L3>)、[独立模拟滴定](<../shared-service/docs/spec/runtime-titration-service.md#L3>) 与 [默认滴定完成](<../shared-service/docs/spec/titration-completion.md#L3-L9>) 将“支持零次后置清洗”写入正式规格。
   - **核心协作路径缺位**：37 份滴定 `spec` 均未覆盖多内部终点共用预算、提前自然终点（`vision_completed`）、`StopCommand` 运行期急刹触发、余液暂停后的恢复续跑（见 [余液检查](<../shared-service/docs/spec/titration-residue.md#L3-L11>)、[预算恢复](<../shared-service/docs/spec/titration-budget-resume.md#L3>)）以及 C# 主动上报 `vision_unavailable` 时的有限段边界暂停；[独立模拟滴定](<../shared-service/docs/spec/runtime-titration-service.md#L5>) 还将模拟客户端“不启动外部程序”写入运行规格（偏离 [共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L43>)）。

3. **滴加正次数后置清洗遇余液改为拒绝阻塞，冲突上层“暂停处置”**
   - **依据**：[首版动作行为](<../shared-service/docs/spec/action-behavior.md#L54>) 与 [L78](<../shared-service/docs/spec/action-behavior.md#L78>) 规定需后置清洗但针筒已知非空时进入普通暂停等待处置。
   - **现状**：[滴加批次收尾](<../shared-service/docs/spec/dropwise-batch-finish.md#L29>)、[滴加后置驱动](<../shared-service/docs/spec/dropwise-post-clean-driver.md#L27>) 与 [完整滴加驱动](<../shared-service/docs/spec/dropwise-driver.md#L42>) 对非空余液返回 `PreconditionFailed`，驱动进入阻塞态（`execution_blocked`），无法产生可恢复暂停点。

4. **`Start` 动作职责倒置与极窄化**
   - **依据**：[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L23>) 要求可选首条 `start` 覆盖后续计划所需资源及依赖。
   - **现状**：[单 Start 受理](<../shared-service/docs/spec/service-start.md#L5>) 仅受理单条 `Start`；无后续动作使 [启动纯检查](<../shared-service/docs/spec/startup-inspection.md#L15>) 需要准备的参考资源恒为空，任务级 `ENABLE` 与 `HOME` 均未实现。同时 [双板使能](<../shared-service/docs/spec/runtime-board-enable.md#L5-L16>) 与 [独立模拟单振荡](<../shared-service/docs/spec/runtime-shake-service.md#L11-L17>) 在宿主启动时自动完成全资源 `REF`/`ENABLE`/`ARM`/零步 `RMOVE`/空针筒声明，令 `Start` 在正式运行会话中退化为空检查。

5. **清洗“待实体液路核对”写成定案，且耗量与液路状态口径漂移**
   - **待定项未标注**：[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L108>) 明确“具体原语分类与清洗步骤待实体液路核对后定义”，但 [清洗取液泵](<../shared-service/docs/spec/clean-intake-pump.md#L15>)、[清洗双泵](<../shared-service/docs/spec/clean-parallel-pump.md#L9-L21>) 将 11 阶段与脉冲/水量写成确定性规范，未标注“默认参数待实机核对”。
   - **耗量增量未对齐**：[共享服务目标](<../shared-service/docs/intent/001-shared-device-service.md#L106>) 仅写 `5 ml` 抽排；下层 [清洗双泵](<../shared-service/docs/spec/clean-parallel-pump.md#L9-L21>) 与 [服务配置](<../shared-service/docs/spec/configuration.md#L48>) 另对 `WATER` 扣减 `1.75 ml`（共用来源每循环合计 `6.75 ml`）。
   - **液路状态语义偏差**：[液路状态与前置清洗](<../shared-service/docs/spec/liquid-path-state.md#L27-L54>) 规定清洗完整完成“建立确认空针筒与清洗依据”，而 [清洗取液泵](<../shared-service/docs/spec/clean-intake-pump.md#L29>) 将 `invalidated_by` 置为 `SourceChanged`，[独立清洗收尾](<../shared-service/docs/spec/standalone-clean-completion.md#L13>) 与 [添加父收尾](<../shared-service/docs/spec/add-completion.md#L17>) 继续保留该失效标记并清空 `skip_basis`。

6. **持久化与平台层重度防御设计偏离“主流程优先、单边界校验”**
   - **依据**：[项目约定](<../AGENTS.md#功能交付与验证>) 要求优先打通主流程、少预设罕见边界；[执行前置校验要求](<../shared-service/docs/intent/003-validated-execution-contexts.md#L25-L144>) 要求每类规则只在所属边界维护一份。
   - **现状**：
     - [Windows 平台适配](<../shared-service/docs/spec/windows-platform.md#L150-L238>) 绕过 Node.js 标准 `fs`，手工封装 NT 内核调用、逐字节校验 x64 结构体偏移，并为测试自身承认无法稳定复现的 `STATUS_PENDING`（同文 [L211](<../shared-service/docs/spec/windows-platform.md#L211>)、[实现状态](<../shared-service/docs/impl/README.md#L169>)）构筑进程级不可逆强引用泄漏隔离体系。
     - [连续不可变发布记录](<../shared-service/docs/spec/publication-chain.md#L5-L63>) 与 [持久化规格](<../shared-service/docs/spec/persistence.md#L94-L252>) 引入 1024 代硬上限（超限后运行目录永久只读，而 `intent` 要求的非零基线与 90 天清理仍未实现），并在同进程内建立多套私有 `WeakMap` 凭据防篡改与发布前后全链重读。
     - 全部 `*-effect-commit.md` 与 `*-state-commit.md`（如 [设备状态提交](<../shared-service/docs/spec/device-state-commit.md#L23>)、[定位两实体提交](<../shared-service/docs/spec/position-effect-commit.md#L30-L42>)）将同进程应用层视为不可信输入，写入器出队时重新全量重算草稿并逐字段比对，推高代码规模并使复杂度警告增至 **210 条**。

7. **根目录公开 API 被收窄为模拟语义**
   - [本机客户端接口](<../docs/spec/client-api.md#L67>) 将 `GET /devices` 定义为“读取已发布的**模拟**设备状态”，偏离 [项目目标](<../docs/intent/project.md>) 对真实与模拟设备的统一接口抽象。

---

### 1.2 契约内部与跨文件直接冲突

| 冲突点 | 涉及位置 | 具体矛盾 |
|---|---|---|
| 核对项字段 4 处同文件冲突 | [设备人工核对](<../docs/spec/reconciliation.md#L36-L95>) | `axis_reference` 字段（L36 `resource_id、position、coordinate_unit、reference_id` vs L93 `reference_disposition=reestablish_before_motion`）；`target_contents` 键名（L39 `target_id` vs L95 与源码 `tube_id`）；`historical_effect.disposition`（L47 含 `measured` vs L77 及源码仅有两项）；`observations`（L58 声明非空 vs L60、L86 要求为空） |
| 模拟停止反馈延迟冲突 | [AT1 工程映射](<../docs/spec/at1-engineering.md#L102>) vs [无活动 HALT](<../shared-service/docs/spec/idle-halt.md#L13>)、[模拟受控急刹](<../shared-service/docs/spec/simulated-abort.md#L9>) | 根目录写模拟 B1/B2 停止延迟 `20/30 ms`；共享服务写 `5/10 ms` 与 `5 ms` |
| 队列容量上限冲突 | [AT1 工程映射](<../docs/spec/at1-engineering.md#L103-L105>) vs [M1 工程映射](<../shared-service/docs/spec/m1-contracts.md#L261>) | 根目录写普通未发送描述 128 条；共享服务写活跃请求含队列最多 32 个 |
| 版本耗尽恢复口径冲突 | [AT1 主机协议](<../docs/spec/pico-protocol.md#L233>) vs [AT1 工程映射](<../docs/spec/at1-engineering.md#L21>) | 前者写“管理配置处理耗尽情况”；后者写“配置更新不能解除耗尽门禁” |
| 阀 PWM 映射断层 | [首版动作行为](<../shared-service/docs/spec/action-behavior.md#L94>) vs [服务配置](<../shared-service/docs/spec/configuration.md#L51>)、[M1 工程映射](<../shared-service/docs/spec/m1-contracts.md#L598>) | 宣称阀角到原生 PWM 映射在配置规格固定，但配置保存旧固件 `duty_u16=1635/4918`，M1 与模拟阀使用 `500/1500 µs` |
| AT1 线格式与状态机微冲突 | [AT1 主机协议](<../docs/spec/pico-protocol.md#L125-L267>)、[AT1 操作与停止](<../docs/spec/at1-control.md#L47-L174>)、[AT1 工程映射](<../docs/spec/at1-engineering.md#L19-L110>) | `RESULT` 范围同文漏列停止控制（L125 vs L223）；错误事件写 `E ERROR` 与 `E NEED_SYNC`/`E STALE_ID` 并存；`PMOVE WATER` 样例 `valve_version=0` 缺协议定义；`DISARM` 状态图漏 `HOLD/FAULT`、`FAULT->HALTING` 误写支持正目标、`RUNNING->HOLD` 后 `RECOVER` 门禁未闭合；`challenge` 长度一处定死 32 位十六进制一处标待实测 |
| 前置清洗循环能力自相矛盾 | [清洗取液阀](<../shared-service/docs/spec/clean-intake-valve.md#L7>)、[前置清洗定位](<../shared-service/docs/spec/clean-position.md#L27>) vs [前置多循环交接](<../shared-service/docs/spec/pre-clean-cycle.md#L5-L9>) | 前两者仍声明仅支持首次或单循环，后者已扩展至全部配置循环 |
| 错指与悬空跨规格声明 | [计划契约](<../docs/spec/plan-contract.md#L52>)、[数据契约](<../docs/spec/lab-data.md#L132>)、[AT1 主机协议](<../docs/spec/pico-protocol.md#L72>) | `plan-contract` 错指 `confirm × mock` 组合在客户端接口规格（实际在 `dsh/docs/spec/mcp-tools.md`）；`lab-data` 宣称无液体标定模式准入在 AT1 操作矩阵确定，但 `at1-control.md` 无此项；`pico-protocol` 引用不存在的“资源规格” |
| 工程目录树、入口与命令冲突 | [工程交付](<../docs/spec/engineering-delivery.md#L48-L107>)、[实施计划](<../docs/spec/implementation-plan.md#L37-L46>) vs [清单](<../package.json#L11-L23>) | 目录树写 `shared-service/src/cli/`（实际为单文件 `cli.ts`）及多个不存在的目录；命令表列出尚未实现的 `test:platform`/`build:firmware`/`verify:release` 而漏列已有的 `test:lint` |

---

### 1.3 违反当前状态与整条替换规则

- **`SupportedPlan` 存在 7 套互掐口径**：[服务请求契约](<../contracts/src/service-requests.ts>) 已定义 **10 种** `SupportedPlan`，但各文档同时残存 1 类（全等待）、2 类（等待+单 UV）、3 类（加单加水）、4 类、6 类、7 类、8 类等过时版本；[滴加运行会话](<../shared-service/docs/spec/runtime-dropwise-service.md#L5-L40>) 单文件内便并存“共 8 类（L5）”“7 项（L19）”“原六类（L26）”“滴定、启动继续按总依赖推进（L40）”。
- **核心汇总大幅滞后源码**：
  - HTTP 路由：[HTTP 服务源码](<../shared-service/src/service/m1-http-service.ts>) 已注册 **20 个 `/v1/*` 路径**，而 [M1 工程映射](<../shared-service/docs/spec/m1-contracts.md#L181-L208>) 仍写仅开放 4 个应用操作、5 条路由且“不开放暂停、取消、恢复和预算修订路由”；[共享服务实现状态](<../shared-service/docs/impl/README.md#L106>) 仍写“6 个认证路由”。
  - 日志事件：[日志契约源码](<../contracts/src/journal-schema.ts>) 定义了 **31 种 `JournalEventType`**，但 [持久化规格](<../shared-service/docs/spec/persistence.md#L53>) 与 [只读重放实现](<../shared-service/docs/impl/journal-replay.md#L7>) 仍写“9 种事件”，[执行记录](<../shared-service/docs/spec/execution-records.md#L46-L72>) 漏列 6 种已实现事件。
  - Schema 份数：[生成脚本](<../scripts/generate.mjs>) 实际生成 **228 份**，[M1-G1 验收](<../docs/impl/m1-g1-acceptance.md#L27>) 与 [共享服务实现状态](<../shared-service/docs/impl/README.md#L129>) 仍写 127 份，各 `impl` 冻结了 `83`–`196` 共 25 种过期值。
  - 复杂度警告数：[工程交付](<../docs/spec/engineering-delivery.md#L129>) 与 [枚举与处理器要求](<../docs/intent/typescript-enums-and-dispatch.md#L11>) 仍写 13 项治理中或其余 43 条警告；`impl` 中记录从 40 漂移至 210 条（`tooling/lint/complexity-allowances.json` 已清空）。
- **过期阶段门禁与进度清单残留**：
  - [实施任务清单](<../docs/spec/implementation-tasks.md#L14-L84>) 在 `spec` 层维护可变打勾清单，`A04` 及 `A11`–`A55` 仍未勾选，同时勾选 `M1-G1` 并反向链接 `impl/`。
  - [TypeScript 领域模型](<../docs/spec/typescript-domain-model.md#L109>)、[枚举与处理器要求](<../docs/intent/typescript-enums-and-dispatch.md#L5-L175>) 及 [领域对象与上下文实现](<../shared-service/docs/impl/domain-objects-and-contexts.md#L63>) 残留“完成后等待人工复审，其余 M1 功能保持暂停”。
  - [请求一致性](<../docs/spec/request-consistency.md#L76-L126>)、[客户端权限](<../docs/spec/client-access.md#L54-L86>)、[系统架构](<../docs/spec/architecture.md#L67-L69>)、[服务发现](<../docs/spec/service-discovery.md#L48-L55>) 保留“待细化/由配置组补齐”节标题与语句，所指内容已在 [服务配置](<../shared-service/docs/spec/configuration.md>) 等文档定稿。
- **7 处失效相对链接与违规外部绝对路径**：
  - `shared-service/docs/impl/` 中以下 7 个文件错误使用 4 级上游路径 `../../../../contracts/src/...`（正确为 3 级 `../../../contracts/src/...`）：[添加批次收尾](<../shared-service/docs/impl/add-batch-finish.md>)、[添加父收尾](<../shared-service/docs/impl/add-completion.md>)、[滴加收尾提交](<../shared-service/docs/impl/dropwise-batch-commit.md>)、[滴加检查提交](<../shared-service/docs/impl/dropwise-inspection-commit.md>)、[滴加来源提交](<../shared-service/docs/impl/dropwise-intake-commit.md>)、[滴加下一份](<../shared-service/docs/impl/dropwise-next-portion.md>)、[滴加目标提交](<../shared-service/docs/impl/dropwise-target-commit.md>)。
  - [首版动作行为](<../shared-service/docs/spec/action-behavior.md#L82>) 引用只读参考目录之外的绝对路径 `H:/PythonProject/pico_export/main.py#L324`；[C# 泵兼容](<../docs/spec/csharp-pump-compatibility.md#L9-L136>)（19 处）与 [视觉项目](<../docs/spec/vision-projects.md#L21-L95>)（7 处）硬编码本机 `H:/CSharpProjects/AITitration/...` 绝对路径及精确行号。

---

## 二、过度赘述、结构碎裂与分层混乱

### 2.1 `shared-service/docs/` 极端微增量裂变

开发过程按单次提交或单个子函数拆分文档，导致 `shared-service/docs/` 膨胀至 **438 份（961 KB）**，[文档导航](<../docs/README.md>) 被拉长至 188 行 / 58.5 KB。以下为主要家族分布：

| 家族 | `spec` 份数 | `impl` 份数 | 合计 | 问题特征 |
|---|---:|---:|---:|---|
| 清洗全系（`clean-*` / `pre-clean-*` / `post-clean-*` / `standalone-clean-*` / `dropwise-post-clean-*`） | 52 | 52 | 104 | 同套废液定位、取排液阀、吸液、等待、双泵、抬针、循环与驱动规则在多套策略前缀下整段重抄 |
| 滴定（`titration-*` / `vision-*` / `next|refill-vision-window` / `service|runtime-titration*`） | 37 | 32 | 69 | 5 份 `spec` 缺 `impl`；含大量 7 行碎片（如 [启动驱动](<../shared-service/docs/spec/titration-start-driver.md>)、[单滴定受理](<../shared-service/docs/spec/service-titration.md>)） |
| 滴加（`dropwise-*` / `service|runtime-dropwise*`，含 `dropwise-post-clean-*`） | 31 | 31 | 62 | 独立重复全套后置清洗 8 对共 16 份 |
| 添加（`add-*`） | 19 | 19 | 38 | 多个“添加首次……”标题滞留，正文已改为多批次 |
| 加水（`water-*`） | 17 | 17 | 34 | 从定位、阀、泵到准备、驱动逐节点成对拆分 |
| 模拟与投影（`simulated-*` / `*-state-commit` / `*-effect-commit`） | 22 | 19 | 41 | 各自重复相同前置门禁、私存重算与全量比对模板 |
| 振荡（`shake-*` / `service|runtime-shake*`） | 8 | 8 | 16 | 按纯运动、预留、执行器、启动、完成、驱动、受理、运行拆成 8 对 |
| 启动（`startup-*` / `runtime-board-enable` / `service-start`） | 8 | 8 | 16 | 按检查、提交、ARM 候选/提交/执行器、驱动、使能、受理拆成 8 对 |
| 核心与运行装配（`m1-contracts` / `persistence` / `windows-platform` / `runtime-*` / `service-*` 等） | 29 | 29 | 58 | [M1 工程映射](<../shared-service/docs/spec/m1-contracts.md>)（685 行）与 [持久化](<../shared-service/docs/spec/persistence.md>)（449 行）按时间追加十余个切片，前后大段自复；`runtime-wait-service.md` 与 `wait-service-run.md` 命名失配 |

### 2.2 分层越界（Spec 写成工单，Impl 写成日记，根目录混入组件实现）

1. **`shared-service/docs/spec/` 混入测试命令、源码路径与多 Agent 工单**
   - 76% 以上的 `spec` 末尾附带 `npm run typecheck/generate/lint`、Vitest `forks`/`--maxWorkers=1`/`--max-old-space-size=8192` 命令、“先单独提交方案再编码”、“最多 3 轮验证”、“M1-G2 全部验收后暂停人工审查”（如 [滴定检查](<../shared-service/docs/spec/titration-inspection.md#L35-L47>)、[ARM 投影](<../shared-service/docs/spec/arm-state-commit.md#L23-L27>)、[任务日志查询](<../shared-service/docs/spec/task-log-query.md#L46-L61>)）。
   - 多份 `spec` 写入多 Agent 并行分工指令（如 [有限段提交](<../shared-service/docs/spec/titration-segment-commit.md#L51>)），并出现 `spec` 反向引用 `../impl/`（[滴定检查](<../shared-service/docs/spec/titration-inspection.md#L5>)、[滴定检查提交](<../shared-service/docs/spec/titration-inspection-commit.md#L5>)）。

2. **`impl/` 沦为一次性测试战报与排错日志**
   - 76.8%（169/220）的 `impl` 记录某次验证瞬间通过的文件与用例数、每轮调试修正经过、过期 Schema/警告数与审查结论（如 [共享服务实现状态](<../shared-service/docs/impl/README.md#L127-L177>)、[补取来源](<../shared-service/docs/impl/titration-refill-source.md#L21-L23>)、[有限段派发](<../shared-service/docs/impl/titration-segment-commit.md#L27-L29>)、[M1-G1 验收](<../docs/impl/m1-g1-acceptance.md#L21-L27>)）。

3. **根目录 `docs/spec/` 跨组件越界**
   - [AT1 操作与停止](<../docs/spec/at1-control.md#L184-L200>)、[AT1 主机协议](<../docs/spec/pico-protocol.md#L58-L68>) 与 [AT1 词汇表](<../docs/spec/at1-glossary.md#L200-L226>) 收录共享服务内部 JSONL 刷盘、内存淘汰、库存与预算术语。
   - [AT1 工程映射](<../docs/spec/at1-engineering.md#L72-L128>) 混入共享服务 TS 解析器补丁语（L76“新增…；原…继续支持”）与整节 M1 模拟夹具。
   - [设备人工核对](<../docs/spec/reconciliation.md#L73-L101>)、[客户端接口](<../docs/spec/client-api.md#L102-L104>)、[视觉项目](<../docs/spec/vision-projects.md#L25-L117>) 与 [数据契约](<../docs/spec/lab-data.md#L80-L90>) 混入 M1 模拟规则、日志重放、CLI 命令行及 DSH 面板交互。
   - [TypeScript 领域模型](<../docs/spec/typescript-domain-model.md#L23-L89>) 复制 `intent` 约 80% 篇幅，并混入 Ajv 共享编译与预热实现以及共享服务内部模块清单；[实施计划](<../docs/spec/implementation-plan.md#L11-L271>) 含约 200 行工时口径与 worktree 协同流程。

### 2.3 跨文件重复制造信息噪音与罕见边界膨胀

| 重复主题 | 分布范围 | 单点建议归属 |
|---|---|---|
| `HALT` 双目标与 `ABORT` 急刹规则 | 根目录 AT1 5 份文件及共享服务/固件文档累计 9 处 | [AT1 操作与停止](<../docs/spec/at1-control.md>)（设备规则）；[视觉协作](<../docs/spec/vision-collaboration.md>)（业务规则） |
| `SYNC`、连续编号、实机开放清单 | AT1 5 份文件各重写 4–6 遍 | [AT1 主机协议](<../docs/spec/pico-protocol.md>) 与唯一实机清单 |
| 标识、版本递增与 WS 快照流语义 | [客户端接口](<../docs/spec/client-api.md#L23-L38>) 与 [请求一致性](<../docs/spec/request-consistency.md#L13-L111>) 逐字重复 | [请求一致性](<../docs/spec/request-consistency.md>) |
| 滴定预算、修订与视觉补取计量原则 | [计划契约](<../docs/spec/plan-contract.md#L101-L141>)、[视觉协作](<../docs/spec/vision-collaboration.md#L5-L215>)、[C# 兼容](<../docs/spec/csharp-pump-compatibility.md>)（文内重复确认量 8 次）、[视觉项目](<../docs/spec/vision-projects.md>)、[客户端接口](<../docs/spec/client-api.md>)、[数据契约](<../docs/spec/lab-data.md>) | 预算口径留 [计划契约](<../docs/spec/plan-contract.md>)，协作消息留 [视觉协作](<../docs/spec/vision-collaboration.md>) |
| 复述式“验证要求”末尾清单 | 根目录 10 份规格与共享服务绝大多数切片末尾 | 删除复述段落，保留增量约束 |
| 协议时序重复图与业务越界图 | [执行时序图](<../docs/spec/pico-execution-sequences.md>)（622 行、16 张 Mermaid 图：5 张重复 `SYNC` 模板，5 张属服务任务/持久化/C# 流程） | 精简至 4–6 张协议主干图 |
| 31 位整数（34 年持续运行）耗尽边界 | [AT1 工程映射](<../docs/spec/at1-engineering.md#L19-L21>)、[AT1 主机协议](<../docs/spec/pico-protocol.md#L54-L56>)、[AT1 操作与停止](<../docs/spec/at1-control.md#L206>) | 收敛或删去非必要预留池与限频分支 |

---

## 三、防御性表达与堆叠“不…”句式（对照 STC）

[项目约定](<../AGENTS.md#中文表达>) 要求少用防御性描述、避免堆叠“不…”句式，在前述定义清晰后无需再补充否定性描述。

### 3.1 甄别边界：需单点保留的安全与计量底线

以下否定表述属于防止误运动、假停机、虚假计量或凭据泄漏的硬边界，应在各自权威文档中**单点保留**：
- 超时或结果不明时：通过 `SYNC` 核对接收状态，**不**自动重发设备命令；实例变化后**不**自动重投旧写请求（[AT1 主机协议](<../docs/spec/pico-protocol.md#L107>)、[请求一致性](<../docs/spec/request-consistency.md#L68>)）。
- 计量底线：执行量未知时保留未知状态，**不能**按 0 处理或直接扣原请求量；`ABORT` 使用确认执行脉冲，**不**以发送脉冲代替（[AT1 词汇表](<../docs/spec/at1-glossary.md#L198>)、[AT1 主机协议](<../docs/spec/pico-protocol.md#L215>)、[数据契约](<../docs/spec/lab-data.md#L41>)）。
- 凭据与锁边界：令牌**不得**进入日志、发现信息或命令行；发现文件失效或超时**不能**用于抢占持锁服务；模拟成功**不**标记为硬件能力已验证（[客户端权限](<../docs/spec/client-access.md#L52>)、[服务发现](<../docs/spec/service-discovery.md#L23>)、[工程交付](<../docs/spec/engineering-delivery.md#L147>)）。

### 3.2 冗余防御与否定堆叠违例

除上述底线外，全范围存在大量多余防御尾巴：`docs/spec` 共检出 **62 处**“只/仅/保持…，不…”与 **33 处**连珠“不…，不…”，`shared-service/docs/spec` 共检出 **205 处**“只/仅/保持…，不…”与 **102 处**连珠“不…，不…”，并在 `*-commit.md` 及动作切片中伴随数百处“保持原值/沿用原”后缀。

高密度文件分布：
- 根目录：[请求一致性](<../docs/spec/request-consistency.md>)（48 次 `不`，0.38/行）、[服务发现](<../docs/spec/service-discovery.md>)（0.27/行）、[数据契约](<../docs/spec/lab-data.md>)（50 次，0.25/行）、[C# 兼容](<../docs/spec/csharp-pump-compatibility.md>)（42 次，0.25/行）、[AT1 操作与停止](<../docs/spec/at1-control.md>)（71 处“不 X”）、[视觉协作](<../docs/spec/vision-collaboration.md>)（53 次）。
- 共享服务：[M1 工程映射](<../shared-service/docs/spec/m1-contracts.md>)、[持久化](<../shared-service/docs/spec/persistence.md>)、[Windows 平台适配](<../shared-service/docs/spec/windows-platform.md>)、[任务生命周期](<../shared-service/docs/spec/task-lifecycle.md>)、[加水生命周期提交](<../shared-service/docs/spec/water-lifecycle-commit.md>)、[启动检查](<../shared-service/docs/spec/startup-inspection.md>)、[滴定补取准备](<../shared-service/docs/spec/titration-refill-preparation.md>)。

典型原文摘录：

1. **单句 3–4 连“不…”排比堆叠（前文已定义为纯查询、纯候选或闭合数据结构）**
   - [单振荡受理](<../shared-service/docs/spec/service-shake.md#L11>)：“只构造候选，**不**发布开始状态、**不**提交记录、**不**发送命令，也**不**调用工厂。”
   - [启动检查](<../shared-service/docs/spec/startup-inspection.md#L5>)：“检查**不**派发命令、**不**建立人工参考、**不**声明空针筒，也**不**发布任务或设备。”
   - [滴定检查](<../shared-service/docs/spec/titration-inspection.md#L27>)：“此候选只选择机械入口，**不**消费预算、**不**启动摄像头、**不**产生加液段或设备效果。”
   - [AT1 操作与停止](<../docs/spec/at1-control.md#L154>)：“（前文已完整定义空目标载荷）**不**发送编号 0 的普通终态，**不**将设备停止记为旧任务的完成，也**不**释放旧任务的未知占用。”
   - [持久化](<../shared-service/docs/spec/persistence.md#L422>)：“迁移**不**重发设备请求，**不**恢复原任务运行，也**不**把进程内请求去重重建为跨重启去重。”
   - [位置解析实现](<../shared-service/docs/impl/transfer-location.md#L13>)：“解析期间**不**读取时钟或设备，**不**分配身份，也**不**写入存储。”（[独立清洗受理实现](<../shared-service/docs/impl/service-clean.md#L7>)、[单 Start 受理实现](<../shared-service/docs/impl/service-start.md#L7>) 同类）

2. **正向定义已闭合，后方追加反面说教或“保持原值”冗余尾巴**
   - [视觉项目](<../docs/spec/vision-projects.md#L33>)：“首版只支持 critical 调速策略……**指数与分阶段策略不在首版可选集合中**。”
   - [计划契约](<../docs/spec/plan-contract.md#L11>)：“未定义字段返回错误，**不静默忽略**。”
   - [请求一致性](<../docs/spec/request-consistency.md#L62>)：“服务在可能产生副作用前建立记录，**不能等设备执行完成后才登记请求**。”（同文 [L66](<../docs/spec/request-consistency.md#L66>)、[L95](<../docs/spec/request-consistency.md#L95>) 同类）
   - [AT1 操作与停止](<../docs/spec/at1-control.md#L192>)：“停止通过 AT1 和板端驱动完成，**服务不另开串口直接写电机板帧**。”（服务与电机板无直连物理通路）
   - [AT1 工程映射](<../docs/spec/at1-engineering.md#L17>)：“REF 接受单资源参考，**不接受 SYSTEM、PLATFORM、VALVE 或板名**。”（[L14](<../docs/spec/at1-engineering.md#L14>) 已定义闭合枚举 `ReferenceResource`）
   - [视觉协作](<../docs/spec/vision-collaboration.md#L62>)：“整段拒绝，**不修改脉冲后执行**。” / [L116](<../docs/spec/vision-collaboration.md#L116>)：“服务在补取时**不伪装成**向目标管交付液体。”
   - [连续不可变发布记录](<../shared-service/docs/spec/publication-chain.md#L21>)：“代次 ID 和规范代次路径**不能**复用历史值……manifest 的 generation_path **不能**是固定初始入口，也**不能**进入 journal/publications 保留命名空间。其他基线、段和证据同样**不得**占用该命名空间。”
   - [ARM 许可投影](<../shared-service/docs/spec/arm-state-commit.md#L13>) 等十余份 `*-commit.md`：先声明只更新少数几个字段，随后再枚举未涉及的十余项实体“保持原值”并附加 2–3 条否定句。

---

## 四、治理优先级建议

1. **P0（先止血：决策对齐与消除直接冲突）**
   - 对两项架构与工程复杂度问题作出明确决策：① 剩余 7 类动作是否回归 `ActionCommand`/`ActionRegistry` 统一执行器以支持任意混合 `move_list`；② 持久化与平台层是否保留 `WeakMap` 凭据防伪、写入器全量重算、1024 代硬墙及手工 NT 隔离。
   - 解决行为与契约直接冲突：对齐滴定视觉就绪与取液下针顺序、滴加正次数后置清洗遇余液走普通暂停处置、清理 [设备人工核对](<../docs/spec/reconciliation.md>) 4 处同文件字段矛盾、统一模拟停止延迟（`20/30 ms` vs `5/10 ms`）、版本耗尽恢复口径、阀 PWM 映射及 `lab-data` / `plan-contract` / `pico-protocol` 悬空引用。
   - 校准“当前状态”并整条替换：移除 [实施任务清单](<../docs/spec/implementation-tasks.md>)，统一 `SupportedPlan`、HTTP 路由、日志事件、Schema 份数与复杂度状态表述，修复 7 处断链。

2. **P1（结构瘦身：按领域合并微文档、划清三层边界）**
   - 将 `shared-service/docs/` 438 份微切片按领域聚合为高内聚文档（如 9 类动作各 1 对、共用清洗引擎 1 对、持久化与平台各自聚合、模拟与状态投影各合并为 1–2 对），同步精简 [文档导航](<../docs/README.md>)。
   - 剥离 `spec` 中的测试命令行、8 GiB 堆参数、源码路径、3 轮流程套话、多 Agent SOP 与反向 `../impl/` 链接；剥离 `impl` 中的逐次测试战报、轮次调试日记与审查评语。
   - 将根目录 `docs/spec/` 中越界的存储故障、M1 模拟参数、CLI 命令、外部 C# 行号清单迁回所属组件层；精简 [执行时序图](<../docs/spec/pico-execution-sequences.md>) 至核心协议主干图。

3. **P2（单点去重与 STC 润色）**
   - 消除根目录跨文件复制（`client-api` 与 `request-consistency`、`plan-contract` 与 `vision-collaboration`、AT1 5 份文件互抄、各文件末尾复述式验收清单），改为单点权威维护与相对路径引用。
   - 单点保留 3.1 中的设备安全、计量与凭据底线，批量删减正向定义后的连珠“不…”排比与“保持原值”冗余尾巴，清理过时的“待细化/由配置组补齐”残余标题与语句。

---

## 附：根目录 `docs/spec/` 21 份文件定位汇总

| 文件 | 行数 | 主要问题分类 | 核心处置建议 |
|---|---:|---|---|
| [reconciliation.md](<../docs/spec/reconciliation.md>) | 127 | **P0** 同文件字段冲突；M1/CLI/重放越界 | 统一字段契约，剥离 M1/CLI/日志重放至共享服务 |
| [implementation-tasks.md](<../docs/spec/implementation-tasks.md>) | 89 | **P0** 进度清单放 `spec`；状态失真；倒链 `impl` | 移出 `docs/spec/` |
| [engineering-delivery.md](<../docs/spec/engineering-delivery.md>) | 173 | **P0** 过期 13 项/43 警告；路径与命令表冲突；worktree/impl 越界 | 校准路径与命令表，删历史进度及 SOP |
| [client-api.md](<../docs/spec/client-api.md>) | 193 | **P0** `GET /devices` 收窄为模拟；CLI/MCP/M1 越界；与 `request-consistency` 重复；防御密度高 | 恢复通用设备抽象，剥离 CLI/MCP 与重复段落 |
| [implementation-plan.md](<../docs/spec/implementation-plan.md>) | 278 | **P1** 不存在路径与过时前提；200 行工时/worktree SOP | 精简为里程碑与依赖边界，校准实际路径 |
| [typescript-domain-model.md](<../docs/spec/typescript-domain-model.md>) | 109 | **P1** 过期停止门禁；Ajv impl 与服务内部模块越界；照搬 `intent` 约 80% | 删流水与内部 impl，引用 `intent` 避免复抄 |
| [csharp-pump-compatibility.md](<../docs/spec/csharp-pump-compatibility.md>) | 165 | **P1** 19 处外部 C# 绝对路径与行号清单越界；WS 路由割裂；文内重复 8 次；防御极高 | 剥离外部源码改造清单，同步 WS 操作清单，STC 瘦身 |
| [vision-projects.md](<../docs/spec/vision-projects.md>) | 159 | **P1** M1 模拟与 5 条 CLI 命令越界；7 处外部 C# 路径；防御高 | 迁出 M1/CLI 与外部细节，清理冗余否定 |
| [plan-contract.md](<../docs/spec/plan-contract.md>) | 147 | **P1** L52 错指与冲突；向下引 `m1-contracts`；与 `vision-collaboration` 重复 | 修正引用与预算单点权威，精简否定堆叠 |
| [lab-data.md](<../docs/spec/lab-data.md>) | 198 | **P1** L132 悬空声明；CLI/DSH/持久化越界；文内重复 4–5 次；防御极高 | 核实或删除悬空条款，迁出组件实现与交互细节 |
| [at1-control.md](<../docs/spec/at1-control.md>) | 218 | **P1** 持久化/存储故障越界；3 处状态机微冲突；71 处“不 X” | 迁出存储故障细节，闭合状态机，清理堆叠否定 |
| [at1-engineering.md](<../docs/spec/at1-engineering.md>) | 128 | **P1** M1 模拟参数与延迟冲突；TS 补丁语；31 位耗尽过度设计 | 迁出 TS 解析与 M1 夹具，对齐模拟延迟 |
| [pico-protocol.md](<../docs/spec/pico-protocol.md>) | 282 | **P1** `RESULT`/错误帧/`valve_version=0`/版本耗尽冲突；发送刷盘越界 | 修复线格式矛盾，迁出服务侧发送提交点 |
| [at1-glossary.md](<../docs/spec/at1-glossary.md>) | 226 | **P1** 收录 13 个共享服务词、8 个通用技术词与 28 行规则表 | 瘦身为纯 AT1 协议术语表 |
| [pico-execution-sequences.md](<../docs/spec/pico-execution-sequences.md>) | 622 | **P1** 5 图重复 `SYNC` 模板，5 图属服务/持久化/C# 越界 | 精简至 4–6 张协议主干图 |
| [request-consistency.md](<../docs/spec/request-consistency.md>) | 126 | **P2** 过期“待配置组确定”；与 `client-api` 重复；防御密度最高（0.38/行） | 改引用配置规格，保留去重/版本单点权威，STC 改写 |
| [numeric-contract.md](<../docs/spec/numeric-contract.md>) | 130 | **P2** 动作等待/分批语义越界；L15 未落地错误码引用 | 迁回动作与协作语义，对齐错误码引用 |
| [client-access.md](<../docs/spec/client-access.md>) | 86 | **P2** 过期“由配置组补齐”；重复矩阵表；防御高 | 改为引用配置规格，删正文对矩阵的复述 |
| [vision-collaboration.md](<../docs/spec/vision-collaboration.md>) | 230 | **P2** 混写已定链接于“待定”节；跨 5 文重复；53 次 `不` | 收敛单点权威，拆清已定与待实测项，STC 改写 |
| [service-discovery.md](<../docs/spec/service-discovery.md>) | 55 | **P2** “待定内容”标题失实；字段连写两遍；防御高 | 删“待定”误导并合并重复字段列举 |
| [architecture.md](<../docs/spec/architecture.md>) | 69 | **P2** “待细化接口”实均已成文且漏入契约表 | 将 7 份契约并入跨组件契约表，保留硬件实测待定说明 |
