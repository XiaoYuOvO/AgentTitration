# 全仓文档与 TypeScript 重构执行路线图

本文档汇总 5 份代码与文档审查报告的交叉依赖分析、经用户确认锁定的 8 项顶层决策基线（`D1`–`D8`），以及供执行 Agent 直接推进的 **Phase 1 → Phase 5 分阶段实施与并行拆分蓝图**。

## 关联审查输入

- [docs-audit-report.md](<docs-audit-report.md>)：`docs/` 与 `shared-service/docs/` 架构偏离、契约冲突、438 份微文档裂变、分层越界与 STC 否定句堆叠审查
- [docs-terminology-review.md](<docs-terminology-review.md>)：词汇表偏离词、高频过度压缩黑话、英文直译与领域歧义词审查
- [shared-service-tasks-review.md](<shared-service-tasks-review.md>)：`shared-service/src/application/tasks`（348 文件）二次分派、56 薄子类碎片化、8 份重复耐用事务流水线与笛卡尔积复制审查
- [typescript-naming-review.md](<typescript-naming-review.md>)：全仓 708 个 TypeScript 源码文件中名不副实、掩盖副作用与跨层词汇过载的类/成员命名核对
- [typescript-over-defensive-audit.md](<typescript-over-defensive-audit.md>)：全仓 718 个 TypeScript 生产文件的纯实现冗余校验（`I-01`–`I-16`）与规格驱动的系统性过度防御（`S-01`–`S-08`）核查

---

## 一、强制工作约束（所有执行 Agent 必读）

1. **方案与代码提交分离**（[AGENTS.md](<../AGENTS.md#方案与代码的提交顺序>)）：
   - 凡涉及需求、架构、类型、接口或实现方案（`spec`/`intent`）的修改，必须**先整体替换对应文档条目并单独创建 Git 提交**，提交成功后再修改代码并创建代码提交。
   - 纯实现优化（不改变既有 `spec` 契约的 `I-*` 项或纯内部符号重命名）可直接修改代码并提交；若同步更新 `impl/`，则在代码定稿后提交。
2. **只保留当前状态与整条替换**（[AGENTS.md](<../AGENTS.md#当前状态与历史>)）：
   - 文档只存储当前有效方案，不得保留旧版本、废弃方案、变更流水、“以此为准”补丁或历史归档。
   - 被聚合替代的微切片文档必须在同一文档提交中直接 `git rm` 删除，并同步更新跨文档相对路径引用。
3. **验证轮数上限与增量检查**（[AGENTS.md](<../AGENTS.md#功能交付与验证>)）：
   - 同一功能关键验证最多 **3 轮**（首次实现后的验证计第 1 轮）；3 轮未通过必须暂停并与用户协商。
   - 代码提交前必须通过关联范围的类型检查（`npm run typecheck`）、构建与 Schema 生成（`npm run generate`，当触及 `contracts/` 时）、规范与圈复杂度检查（`npm run lint`）及受影响关键测试。
4. **STC 简明技术性中文**（[AGENTS.md](<../AGENTS.md#中文表达>)）：
   - 文档、注释与提交说明少用防御性描述，正向定义闭合后不再追加连珠“不…”排比与“保持原值”冗余尾巴；仅单点保留防止误运动、假停机、虚假计量或凭据泄漏的硬安全底线。

---

## 二、已锁定的 8 项顶层决策基线（Phase 0 结论）

以下决策已由用户确认锁定，执行 Agent 无需再次发散或回退：

### D1：动作编排架构（分两步向统一多态收敛）
- **第一步（底层与任务目录结构收敛）**：
  1. **消除二次分派**：由具体执行策略对象（原 `*ExecutorScope`，更名为 `*ExecutionPolicy`）直接提供 `createReservation`、`createQuery`、`prepareAdvance`，删除 [position-reservation.ts](<../shared-service/src/application/tasks/position-reservation.ts>)、[valve-reservation.ts](<../shared-service/src/application/tasks/valve-reservation.ts>)、[intake-pump-reservation.ts](<../shared-service/src/application/tasks/intake-pump-reservation.ts>)、[pump-reservation.ts](<../shared-service/src/application/tasks/pump-reservation.ts>)、[clean-parallel-reservation.ts](<../shared-service/src/application/tasks/clean-parallel-reservation.ts>)、[clean-wait-factory.ts](<../shared-service/src/application/tasks/clean-wait-factory.ts>) 共 6 个中央全局路由文件。
  2. **抽取统一耐用设备事务骨架**：将 `Position`、`Valve`、`Pump`、`IntakePump`、`CleanParallelPump`、`StartupArm`、`Uv`、`TitrationSegment` 重复实现的 `Reserve → Submit → RecordRegistered → RecordObservation → Settle` 两阶段耐用事务状态机收敛为 **1 份统一事务执行骨架**，通过窄策略接口注入各原语差异。
  3. **合并同职责薄子类并按子域建目录**：按 [typescript-domain-model.md](<../docs/spec/typescript-domain-model.md#L63>) 收拢 56 个仅含单行 `super(...)` 的薄执行器子类文件与 4 个清洗驱动壳文件，将 `shared-service/src/application/tasks/` 平铺的 348 个文件按子域划分目录。
  4. **参数化同构子流程状态转换**：针对 `Water`、`Add`、`Dropwise`、`Titrate` 共享的移液与清洗阶段（如 `IntakeLift`、`DispensePump`、前后置与独立清洗），通过读写适配器合并重复的 `Transition` 与 `Advance` 实现。
- **第二步（顶层统一接入 `ActionRegistry` 多态调度）**：
  - 将全部 9 类动作统一接入 [action-registry.ts](<../shared-service/src/application/actions/action-registry.ts>)，由统一任务执行器按 `move_list[action_index]` 顺序多态推进（`Titrate` 视觉窗口长交互作为受控异步协作步接入），彻底移除 `SupportedPlan` 单动作/固定序列白名单，支持任意合法 `move_list` 组合。

### D2：持久化防御与写入模型（回归本机崩溃可靠性，彻底瘦身）
- **保留的核心底线**：运行目录独占锁、设备发送意图先 `fsync` 刷盘再下发串口、单条权威日志哈希链与崩溃尾部残片隔离（`TailQuarantine`）。
- **彻底裁撤的过度防御**：
  1. **移除同进程 `WeakMap` 凭据防伪**：删除 `PublishedJournalReader`、`prepareTailPublication`、`prepareCompletePublication`、`publishRecoveryPublication` 等同进程内部模块间的私有 `WeakMap` 一次性认领凭据机制。
  2. **落地 `S-01`（持锁单次全链验证）**：进程持有目录独占锁期间，启动恢复与日切滚动合并为「初始单次全量读取验证 → 准备与原子发布 → 仅增量校验新发布记录与新活动段尾部」，取消发布前后的 5 遍全链重放与 3 遍候选重读。
  3. **落地 `S-02`（写入器在线单次计算落盘）**：在线受控写入改为在写入器串行队列内基于内部权威状态**单次计算并落盘**（或仅核对实体版本号与关键不变式），不再把同进程应用层刚生成的草稿当作不可信输入重跑整套应用层状态转换与整树 `sameValue` 深比较；磁盘重放仅做格式、哈希链与基本状态连续性校验，大幅裁撤 29 个 `business-*-matching.ts` 镜像重算文件。
  4. **移除 1024 代永久只读硬墙**：在规格中取消“1024 代后运行目录永久只读”的设计，对齐 [001-shared-device-service.md](<../shared-service/docs/intent/001-shared-device-service.md#L86>) 的“非零恢复基线 + 90 天到期清理”模型（具体清理功能在 Phase 5 实现）。

### D3：Windows 平台层与文件会话（锁留 Win32，普通文件 I/O 退回 Node.js `fs`）
- **保留部分**：Koffi Win32 目录独占锁（`CreateFileW` 独占 `locks/service.lock`）、设备全局互斥体（`Global\AT.Device.<hash>`）以及独立 Worker 线程串行执行磁盘 I/O（避免阻塞主线程急停控制）。
- **简化与移除部分**：
  1. **日常文件操作退回 Node.js 标准 `fs`**：Worker 内的普通目录创建、文件打开、读取、完整追加、`fsync` 与同目录原子改名改用 Node.js 标准 `fs`，彻底移除手工拼装 x64 结构体偏移的 `NtCreateFile`/`NtSetInformationFile` 原生封装（`nt-relative-native.ts`、`nt-publication-native.ts` 等）、逐段父目录句柄常驻及 `STATUS_PENDING`（`0x103`）进程级不可逆强引用隔离体系。
  2. **同步清理文档**：修订 [windows-platform.md](<../shared-service/docs/spec/windows-platform.md>)，并直接删除因此失效的 [004-native-allocation-scope.md](<../shared-service/docs/intent/004-native-allocation-scope.md>) 与 `native-allocation-scope.ts`。
  3. **落地 `S-06` 与 `S-07`**：文件会话路径规范化与字节范围校验收拢到 Worker 接收边界单次执行（`S-06`）；取消非权威 `discovery/service.json` 发布后的第三次整文件读回，以及 `.retired-*`/`.stale-*` 诊断归档文件改名后的重读校验（`S-07`）。

### D4：公共契约 `contracts/` 边界、公开命名与 `S-03`/`S-04`/`S-05`/`S-08`
趁项目处于未发布首版（`0.1.0-dev.0`），一次性收口以下规格与契约改造：
- **`S-03`**：`store.commit` 返回 `Durable` 后，执行器与驱动仅执行 O(1) 版本号（`version`、`task_version`、`progress_seq`、`device_state_version`）、`inflight_unit` 身份及 `storage_epoch`/`communication_generation` 核对，取消回读后的整树 `sameValue` 深比较与零写入分支重读。
- **`S-04`**：将 `acceptance_resources` 与已解析只读视觉项目/模型索引纳入 `ValidatedTaskDefinition` 固定任务保证，仅在任务受理/恢复边界运行 1 次 `analyzeTaskAcceptanceResources`，消除滴定每步与每加液段的全量重算及伪造历史任务套娃校验。
- **`S-05`**：TypeBox Schema 仅保留给外部协议（HTTP/WS/MCP/CLI）、配置文件与持久化日志/快照边界；纯进程内函数入参包与中间上下文退出 TypeBox Schema，改为 TypeScript `Readonly<...>` 与受控上下文类（同时移除 `DoneDecisionSchema` 中重复的 `next_progress` 与 `equalJson()`）。
- **`S-08`**：`recoverRuntimeJournal` 与 `inspectInitializedRuntime` 支持复用启动已校验的 `CredentialAuthority`，避免持锁启动重复读盘校验 `credentials/access.json`；合并模拟设备准备流程中冗余的 4 次 `STATE SYSTEM` 查询并移除收尾对静态能力位的重检。
- **`contracts/` 公开符号与 JSON 字段正名**（按 [typescript-naming-review.md](<typescript-naming-review.md>) 全面落地）：
  - 去除研发里程碑 `M1*` 前缀（`M1DeviceObservationSchema → DeviceObservationSchema`、`M1FactDraftSchema → FactDraftSchema`、`m1-http-service.ts`、`m1-vision-socket.ts` 等）；
  - `WaitTaskControlViewSchema → TaskControlViewSchema`、`TaskSubmitResponseSchema → ApiWriteResponseSchema`、`EndpointSchema → TitrationEndpointSchema`、`PhysicalKnowledge → StateCertainty`；
  - 已落盘记录内的 `Saved*.draft` 字段更名为 `commit` 或 `entry`；`SimulationBusinessCommitSchema` 联合分支统一 `*DraftSchema` / `*CommitSchema` 命名；
  - `requested_micro_logic` / `quantizeAxisMicroPosition` 更名为 `requested_scaled_coordinate` / `quantizeScaledAxisPosition`；
  - `TailIsolation*` 更名为 `TailQuarantine*`。

### D5：清洗双泵液路（`3.A` 暂缓代码改动）
- 当前清洗阶段的注射泵（`-200000` 脉冲 / `5 ml`）与水泵（`+100000` 脉冲 / `1.75 ml`）同板 `PAR_SYRINGE_WATER` 联动及共用来源每循环 `6.75 ml` 耗量，在规格文档中明确标注为**“基于旧固件 `clear` 的默认参考参数，具体原语拆分（大概率改为两泵独立运行）与耗量待实机液路核对后调整”**。
- 本轮代码只把 4 套重复清洗模块合并为单一共用清洗模块，暂不修改双泵 `PAR` 清洗步骤代码；待实机液路确认后，仅在合并后的单点清洗模块与配置中局部调整。

### D6：文档词汇表与全仓术语替换
- **先修订并瘦身 [at1-glossary.md](<../docs/spec/at1-glossary.md>)**：
  1. 移出属于共享服务内部的 13 个业务提交/存储术语与 8 个通用技术词，使 `at1-glossary.md` 保持为纯 AT1 协议与停止控制词汇表（服务侧术语归入 `shared-service/docs/spec/` 架构/持久化文档）。
  2. 全面采用 [docs-terminology-review.md](<docs-terminology-review.md>) 的替换方案：
     - **词汇表级修订**：`线协议/线编码/线上 → 传输协议/报文编码/报文中`、`新鲜快照/新鲜查询 → 最新快照/实时查询`、`门禁（操作/通信/业务/空针筒门禁）→ 前置校验/准入检查/守卫条件`、`信封/日志壳 → 协议帧头/日志外层公共字段`、`通信代次/存储代次/剂量纪元 → 统一为纪元（epoch）/存储世代/加液轮次`、`输出堵塞 → 输出阻塞`、`证据依据 → 证据来源`、`坏帧/坏行 → 损坏帧/损坏记录`、`显式处置/待处置 → 人工干预/故障处理`。
     - **高频黑话与直译清理**：全面清除 `私存`（改“内部状态/持久化状态”）、泛化的 `候选/草稿`（按语义拆为“状态转移结果/待提交变更/临时文件/未核实参考值”）、单字硬拼前缀 `纯X`/`原X`/`父X`/`零X`/`单X`、`两/三实体`（改“跨实体原子提交”或点明具体实体）、`尾隔离`（改“损坏尾部截断/隔离”）、`首片/本片`（改“首期实现/本阶段”）、`合法哈希篡改`（改“哈希校验通过但业务字段被篡改”）、`旧发现退役`（改“清理/归档过期服务发现文件”）、`幸存证据`（改“存留证据”）、`管理运动/管理阀`（改“运维手动运动/手动切阀”）、`排空应用/排空文件会话`（改“等待在途请求完成”）、`固定机器码`（改“结构化错误码”）、`夹具`（改“测试数据/测试样例”）、`影子表`（改“暂存状态副本”）、`许可` 多义混用、`名额`（改“并发槽位/任务占位”）、`微逻辑坐标`（改“定点整数逻辑坐标”）。

### D7：438 份微文档聚合与三层边界净化
- **`shared-service/docs/spec/`（223 份 → 约 15–20 份高内聚领域规格）**：
  - 按领域聚合：架构与命令模型、配置与运行目录、Windows 平台适配、持久化与恢复、液路状态与共用清洗引擎、9 类实验动作（`start`/`wait`/`uv`/`water`/`add`/`dropwise`/`titrate`/`clean`/`shake` 各 1 份或按族聚合）、视觉协作与项目、设备状态投影与人工核对、错误码开放边界。
  - **彻底剥离越界内容**：删除全部 `npm run` / Vitest `--max-old-space-size=8192` 命令行、硬编码 `.ts`/`.mjs` 源码与测试路径、“最多 3 轮验证/先提交方案再编码”流程套话、“M1-G2 暂停人工审查”门禁语、多 Agent 并行工单指令，以及反向指向 `../impl/` 的链接。
- **`shared-service/docs/impl/`（215 份 → 按领域对应的精简实现说明）**：
  - 在 Phase 3 代码重构完成后，按聚合后的领域重写为反映真实目录结构、核心类职责、状态机流转与构建运行细节的文档。
  - **彻底清除历史流水**：删除全部一次性测试通过文件/用例计数、轮次调试排错日记、冻结的历史 Schema 份数（`83`–`196`）、历史 `lint` 复杂度警告数（`40`–`210`）及独立审查评语。
- **根目录 `docs/` 与导航 [docs/README.md](<../docs/README.md>)**：
  - 从根目录 `docs/spec/` 移除 [implementation-tasks.md](<../docs/spec/implementation-tasks.md>)；将越界混入根目录的共享服务 JSONL 刷盘细节、M1 模拟参数、CLI 命令参数、DSH 面板细节及本机外部 `H:/CSharpProjects/...`、`H:/PythonProject/pico_export/...` 硬编码绝对路径剥离或迁回对应组件层。
  - [pico-execution-sequences.md](<../docs/spec/pico-execution-sequences.md>)（622 行 16 张图）精简至 4–6 张核心协议主干时序图。
  - [docs/README.md](<../docs/README.md>)（188 行 / 58.5 KB）随微文档聚合大幅瘦身为清晰的组件与领域导航表。

### D8：重构与行为修正 / 未开发增量功能的排期切分
- **纳入本轮重构（Phase 1–4）同步完成**：
  - 全套架构收敛、过度防御裁剪（`I-01`–`I-16`、`S-01`–`S-08`）、全仓 TS 命名正名、472 份文档聚合与术语/STC 治理；
  - 全部规格文档校准回 `intent` 原义（消除把临时窄化写死为正式规格的表述）；
  - 在 Phase 3B 任务层重构时**顺带修复 3 项既有流程逻辑错位**：
    1. **滴定启动顺序正序化**：改为先创建视觉会话、交付固定项目并确认 C# 相机与模型就绪，再执行来源取液（扣库存）与目标管下针切阀（对齐 [vision-projects.md](<../docs/spec/vision-projects.md#L127>)）。
    2. **滴加正次数后置清洗遇余液改走普通暂停**：当 `post_clean_count > 0` 且滴加完成时针筒存在已知非空余液，由抛 `PreconditionFailed` 进入 `execution_blocked` 死阻塞改为进入**普通暂停（`TaskStatus.Paused`）**等待人工处置余液（对齐 [action-behavior.md](<../shared-service/docs/spec/action-behavior.md#L54>)）。
    3. **清洗完整完成后清除液路失效标记**：在独立清洗、前置清洗、后置清洗完整收尾提交时，清除吸液阶段设置的 `invalidated_by = SourceChanged`，建立确认空针筒与有效清洗依据（对齐 [liquid-path-state.md](<../shared-service/docs/spec/liquid-path-state.md#L54>)）。
- **切分至 Phase 5（在 Phase 1–4 干净底座上逐项迭代开发的新功能）**：
  1. 滴定支持 `post_clean_count > 0` 后置清洗执行与提前到终点时的余液暂停恢复续跑；
  2. 滴定多内部终点共用预算、提前自然终点（`vision_completed`）、运行期 `StopCommand` 触发受控急刹、C# 主动上报 `vision_unavailable` 时的有限段边界暂停，以及自动启动/绑定外部 C# 程序；
  3. `Start` 动作按后续计划资源执行任务级控制板 `ENABLE` 与 `HOME` 回零流程；
  4. 持久化 90 天保留期到期自动生成非零恢复基线并清理历史详情。

### 附：源码核查已确认的根目录契约细节校准（Phase 1C 直接采用）
- **[reconciliation.md](<../docs/spec/reconciliation.md>) 4 处同文件冲突**：统一对齐现行 [reconciliation-query.ts](<../contracts/src/reconciliation-query.ts>) 与 [reconciliation-submit.ts](<../contracts/src/reconciliation-submit.ts>)——`axis_reference` 使用 `reference_disposition=reestablish_before_motion`；`target_contents` 键名统一为 `tube_id`；`historical_effect.disposition` 统一为 `operator_accounted` 与 `unreconstructable_acknowledged` 两项；`observations` 规则统一为“分步登记时非空，`refresh_evidence: true` 或纯等待中断 `finalize: true` 时为空数组”。
- **过期常数与接口口径对齐源码**：
  - 活跃设备请求队列上限统一为 `32`（修正 [at1-engineering.md](<../docs/spec/at1-engineering.md#L103>) 的 `128`）；
  - 模拟 B1/B2 停止反馈延迟统一为 `5/10 ms`（修正 [at1-engineering.md](<../docs/spec/at1-engineering.md#L102>) 的 `20/30 ms`）；
  - 阀输出统一使用微秒脉宽 `500/1500 µs`（修正 [configuration.md](<../shared-service/docs/spec/configuration.md#L51>) 残留的旧 `duty_u16=1635/4918`）；
  - [client-api.md](<../docs/spec/client-api.md#L67>) 中 `GET /devices` 恢复为通用设备状态查询描述，不再收窄为“模拟设备”；
  - 修正 [plan-contract.md](<../docs/spec/plan-contract.md#L52>)、[lab-data.md](<../docs/spec/lab-data.md#L132>)、[pico-protocol.md](<../docs/spec/pico-protocol.md#L72>) 的错指与悬空引用，以及 [engineering-delivery.md](<../docs/spec/engineering-delivery.md#L48-L107>) 与 [package.json](<../package.json>) 不一致的目录树和脚本命令表。

---

## 三、分阶段执行与并行拆分蓝图（Phase 1 → Phase 5）

```text
Phase 1 (6 路可并行：1A 核心快赢 │ 1B-1 设备 │ 1B-2 模拟 │ 1B-3 客户端/CLI/MCP │ 1B-4 服务与视觉端口 │ 1C 根目录 docs/)
   │
   ▼
Phase 2 (单轨串行汇聚屏障：先提交契约 spec → 统一修改 contracts/src/* + scripts/generate.mjs + 引用适配)
   │
   ▼
Phase 3 (3 条重型子系统轨并行，每轨内严格执行“步骤 1 聚合领域 spec 并独立 commit → 步骤 2 代码重构 commit”)
   ├─ 轨 3A：持久化与运行装配 (infrastructure/persistence + infrastructure/runtime)
   ├─ 轨 3B：任务编排与动作层 (domain/validated-task + application/actions + application/tasks + application/service-*)
   └─ 轨 3C：Windows 平台层 (infrastructure/platform)
   │
   ▼
Phase 4 (按领域并行重写 shared-service/docs/impl/ → 单点串行终校 docs/README.md、断链、禁用词与全量验收)
   │
   ▼
Phase 5 (在干净底座上逐项迭代 D8 切分的 4 组未开发增量功能)
```

---

### Phase 1：基础快赢、边缘子系统清理与根目录文档重构（6 路可并行）

> **目标**：在不触发全仓契约大改的前提下，优先合入 `I-01` 编译缓存大幅加速后续每轮测试与 Schema 生成，修复 `I-15` 句柄泄漏缺陷，并并行完成 4 个外围独立代码模块与根目录 `docs/` 的整治。

| 并行工单 | 负责范围（独占文件边界） | 具体执行内容 | 提交要求 |
|---|---|---|---|
| **工单 1A**<br>核心快赢与缺陷止血<br>*(建议最先合入)* | • [contracts/src/validation.ts](<../contracts/src/validation.ts>)<br>• [shared-service/src/service/m1-http-service.ts](<../shared-service/src/service/m1-http-service.ts>)（仅 L83-L88 `send()`）<br>• [shared-service/src/infrastructure/platform/runtime-ownership.ts](<../shared-service/src/infrastructure/platform/runtime-ownership.ts>)<br>• [shared-service/src/infrastructure/platform/win32-file-write.ts](<../shared-service/src/infrastructure/platform/win32-file-write.ts>)<br>• [shared-service/src/infrastructure/runtime/runtime-vision-projects.ts](<../shared-service/src/infrastructure/runtime/runtime-vision-projects.ts>)<br>• [shared-service/src/infrastructure/runtime/runtime-task-logs.ts](<../shared-service/src/infrastructure/runtime/runtime-task-logs.ts>) | 1. **落实 `I-01`**：在 `validation.ts` 中使用 `WeakMap<TSchema, ValidateFunction>` 缓存 Ajv 编译结果与已预热集合；移除 `m1-http-service.ts:send()` 的运行时出站 Ajv 校验，改为泛型 `Static<S>`；将 `initial-runtime-bundle.ts`、`service-application.ts` 等函数体内的 `createValidator` 提至模块顶层。<br>2. **落实 `I-15` 前置止血**：删除 `WindowsRuntimeOwnership.release()` 关闭句柄前的 5 次 Win32 `inspectDirectory` 回查（修复祖先目录改名导致锁句柄永久泄漏的缺陷）；`win32-file-write.ts:42` 改为零拷贝视图 `Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)`；删除 `runtime-vision-projects` 的 UUIDv4 碰撞遍历与 `runtime-task-logs` 的重复正整数校验。 | 纯实现优化，无需改 `spec`，直接做 **1–2 次代码 commit**。 |
| **工单 1B-1**<br>AT1 设备协议层清理 | • `shared-service/src/infrastructure/device/**` | 1. **落实 `I-13`**：明确 `intent`/`evidence` 单次拷贝归属（统一在 `JournalDevicePolicy.retain` 入缓冲时克隆），删除 `result()` 对新解析 `snapshot` 的克隆；`retain` 估算内存改用 `Buffer.byteLength(JSON.stringify(...))` 替代每 500 ms `PING` 的 `canonicalJson`；拆出无校验 `formatParams` 使单条 `PAR` 仅做 1 次 Ajv；删除 `abort-result`、`parallel-results`、`parameter-commands` 相邻重复校验。<br>2. **落实 `I-07`/`I-09` 设备部分**：删除 `At1DevicePort.pump` 在同步 `recordUnpersisted` 后的重复 `authorization`/`restrictedAllowed` 检查；删除 `NativeCommandRegistry`、`native-result`、`at1-result-observers` 的闭合表死分支与重复 `operation` 判断。<br>3. **落实设备层命名**：`ResultFields.fault() → reason()`、`DeviceTicketState.freeze(code) → fail(code)/abort(code)`。 | 纯实现优化，**1 次代码 commit**。 |
| **工单 1B-2**<br>设备与视觉模拟器清理 | • `shared-service/src/infrastructure/simulation/**` | 1. **落实 `I-14`**：移除 `SimulatedPico` 9 处永不可达的 `2_147_483_647` 版本溢出死分支；在内存记录保留结构化终态摘要供 `reportAbort` 直读（不再先格式化线协议帧再调主机解码器反解析）；精简 `simulated-pico-worker` 双向重复校验与写前双重字节拷贝；`SimulatedVisionPort.deliver` 删去相邻第二次 `immutableCopy`；`snapshot-fixture` 按 3 个固定变体懒缓存冻结快照；消除 `task-resource-input` 重复 `canonicalJson`。<br>2. **落实模拟器命名**：`simulated-pico-unit.ts` 中通用运动状态 `PumpState → AxisMotionState`。 | 纯实现优化，**1 次代码 commit**。 |
| **工单 1B-3**<br>客户端、CLI 与 DSH MCP 清理 | • [shared-service/src/cli.ts](<../shared-service/src/cli.ts>)<br>• `shared-service/src/infrastructure/client/**`<br>• `dsh/src/mcp/**` | 1. **落实 `I-11`**：`CliCommand` 改为 `parseInput(options): TInput` 单次解析并透传强类型参数，交由最终超集 Schema 单次校验（消除 `task_id` 6 重校验与 `randomUUID()` 回验）；MCP `ExecutionStatusTool` 的 `StatusDetail`/`LogsDetail` 去除子层重复 `ValidatedHandler`，`createMcpServer` 查静态 `handlers` 表改用 `Object.hasOwn`；`discovery.ts` 提供已验证配置内部入口，`http-client.ts` 删除 `record()` 及重复 `validateIdentity`。<br>2. **落实命名**：`dsh/src/mcp/server.ts` 中 `StatusDetail`/`LogsDetail`/`*Call` 更名为 `StatusDetailHandler`/`*QueryHandler`。 | 纯实现优化，**1 次代码 commit**。 |
| **工单 1B-4**<br>服务鉴权、准入与视觉端口清理 | • [shared-service/src/service/credentials.ts](<../shared-service/src/service/credentials.ts>)<br>• [shared-service/src/service/request-admission.ts](<../shared-service/src/service/request-admission.ts>)<br>• [shared-service/src/service/socket-vision-port.ts](<../shared-service/src/service/socket-vision-port.ts>)<br>• [shared-service/src/service/m1-vision-socket.ts](<../shared-service/src/service/m1-vision-socket.ts>)<br>• [shared-service/src/ports/vision.ts](<../shared-service/src/ports/vision.ts>) | 1. **落实 `I-10` 与 `I-09` 鉴权部分**：`CredentialAuthority.authenticate()` 仅校验外部 `sessionId`，`validateCurrentIdentity()` 删除每次重跑的 `validatePrincipal` Ajv（保留 O(1) 实时 `status` 与 `credential_version` 核对），删除 `credentials.ts` 闭合表死分支；`RequestAdmission` 改用入库单次深冻结返回只读引用，去除 2–3 次 `structuredClone`、重复 `validateUuid` 与终态双次 `canonicalJson`；合并 `SocketVisionPort.review()`/`exchange()` 自比对，`matchReady`/`release` 改为直接字段比对。<br>2. **落实视觉端口命名**：`VisionSocketConnection.active() → ensureActive()`、`VisionBrakeWatch.ready() → publishSegmentRegistered()`、`.match() → tryHandleBrakeRequest()`、`VisionPort.start() → waitForConnection(signal)`。 | 纯实现优化，**1 次代码 commit**（与 1A 错开 `m1-http-service.ts`）。 |
| **工单 1C**<br>根目录 `docs/` 重构与词汇表定稿 | • `docs/spec/**`（21 份文件）<br>• `docs/impl/**`（5 份文件）<br>• `docs/intent/typescript-enums-and-dispatch.md` | 1. **修订并瘦身 [at1-glossary.md](<../docs/spec/at1-glossary.md>)**：按 **D6** 替换全部偏离术语，移出共享服务内部术语，压缩为纯 AT1 协议词汇表。<br>2. **消除 P0 冲突**：按“附：源码核查已确认的根目录契约细节校准”修复 [reconciliation.md](<../docs/spec/reconciliation.md>)、[at1-engineering.md](<../docs/spec/at1-engineering.md>)、[client-api.md](<../docs/spec/client-api.md>)、[engineering-delivery.md](<../docs/spec/engineering-delivery.md>)、[plan-contract.md](<../docs/spec/plan-contract.md>)、[lab-data.md](<../docs/spec/lab-data.md>)、[pico-protocol.md](<../docs/spec/pico-protocol.md>)、[at1-control.md](<../docs/spec/at1-control.md>)，并 `git rm` 移除 [implementation-tasks.md](<../docs/spec/implementation-tasks.md>)。<br>3. **剥离越界、去重与 STC 润色（P1/P2）**：按 [docs-audit-report.md](<docs-audit-report.md#附根目录-docsspec-21-份文件定位汇总>) 逐文剥离 M1/CLI/重放/外部 C# 绝对路径行号/worktree SOP，消除跨文整段复抄，将 [pico-execution-sequences.md](<../docs/spec/pico-execution-sequences.md>) 精简至 4–6 张主干图，清理 `docs/impl/` 过期 Schema 计数与流水，全量套用新词表与 STC。 | 纯文档修改，按专题拆为 **1–2 次方案 commit**（暂不改 `docs/README.md` 下半部共享服务列表）。 |

---

### Phase 2：公共契约 `contracts/` 汇聚屏障（单轨串行）

> **目标**：`contracts/src/` 是全仓编译与 `schemas.json` 的扇出中心。在此阶段集中完成 `S-05` 与 `contracts/` 公开导出/字段正名，避免 Phase 3 多轨并行时发生跨模块导入冲突。

1. **步骤 2.1（方案 commit）**：
   - 更新涉及公共契约类型与字段定义的规格说明（汇总 `D4` 中的 `S-05` 内部参数包退出 TypeBox 清单，以及 `contracts/` 公开 Schema、枚举与字段更名对照表），单独提交文档。
2. **步骤 2.2（代码 commit）**：
   - **落实 `S-05`**：将 [action-decision.ts](<../contracts/src/action-decision.ts>)（`DoneDecision` 移除重复 `next_progress` 与 `equalJson`）、[task-runtime-schema.ts](<../contracts/src/task-runtime-schema.ts>)、[recovery-input.ts](<../contracts/src/recovery-input.ts>)、[action-subprogress.ts](<../contracts/src/action-subprogress.ts>) 等纯进程内函数入参包/上下文迁出 TypeBox Schema（改为 TS `Readonly` 类型或移入 `shared-service/src/` 受控上下文），仅保留外部协议、配置与持久化记录 Schema。
   - **落实 `D4` 契约层重命名**：
     - [wait-task-control.ts](<../contracts/src/wait-task-control.ts>) → `task-control.ts`（`WaitTaskControlViewSchema → TaskControlViewSchema`、`WaitTaskControlHttpSchema → TaskControlHttpSchema`）；
     - [service-http.ts](<../contracts/src/service-http.ts>) 中 `TaskSubmitResponseSchema → ApiWriteResponseSchema`；
     - [device-observation.ts](<../contracts/src/device-observation.ts>) 中 `M1DeviceObservation* → DeviceObservation*`、`M1FactDraft* → FactDraft*`；
     - [titration-progress.ts](<../contracts/src/titration-progress.ts>) 中 `EndpointSchema → TitrationEndpointSchema`；
     - [physical-state.ts](<../contracts/src/physical-state.ts>) 中 `PhysicalKnowledge → StateCertainty`；
     - [inventory.ts](<../contracts/src/inventory.ts>) 等处 `InventoryCandidate → UnverifiedInventory`、`CandidateResourceConfiguration → UnverifiedResourceConfiguration`；
     - [tail-isolation.ts](<../contracts/src/tail-isolation.ts>) → `tail-quarantine.ts`（`TailIsolation* → TailQuarantine*`）；
     - [titration-segment.ts](<../contracts/src/titration-segment.ts>) 与 [vision-window-commit.ts](<../contracts/src/vision-window-commit.ts>) 中已刷盘记录 `Saved*.draft → commit`（或 `entry`）；
     - [simulation-commit.ts](<../contracts/src/simulation-commit.ts>) 与 [journal.ts](<../contracts/src/journal.ts>) 统一同层 `*DraftSchema` / `*CommitSchema` 命名；
     - 坐标缩放字段 `requested_micro_logic → requested_scaled_coordinate`。
   - 同步更新 [scripts/generate.mjs](<../scripts/generate.mjs>) 与全仓 import 引用点，运行 `npm run typecheck && npm run generate && npm run lint` 并通过契约测试后，创建 **1 次完整代码 commit**。

---

### Phase 3：三大核心代码子系统并行重构（3 路并行）

> **并行隔离说明**：Phase 2 完成后，`contracts/src/` 已冻结。以下 **3A、3B、3C** 三个工单分别独占 `infrastructure/{persistence,runtime}`、`{domain,application}`、`infrastructure/platform`，目录完全正交，可由 3 个 Agent 在独立分支/worktree 并行推进。
> - **唯一跨轨交界**：轨 3C 将 `ReadSession*` 更名为 `FileSession*` 时，在原文件保留 `export { ... as ReadSession... }` 薄过渡别名；待 3A 与 3C 合流后再删去过渡别名。

---

#### 并行轨 3A：持久化与运行装配层（`infrastructure/persistence/` + `infrastructure/runtime/`）

##### 步骤 3A-1：聚合持久化与运行时 `spec`（先独立创建方案 commit）
- 将 `shared-service/docs/spec/` 下属的持久化、发布链、尾隔离、日志重放、任务日志查询、运行目录、发现发布、恢复装配、各独立模拟服务运行会话（`runtime-*-service.md`、`*-effect-commit.md`、`*-state-commit.md`）等 **50+ 份碎片 `spec` 聚合为 3–4 份高内聚规格**：
  1. `persistence-and-recovery.md`（权威事件日志、单队列单次计算落盘 `S-02`、持锁单次全链恢复与尾隔离 `S-01`、任务日志分页、90 天基线保留规划）；
  2. `runtime-and-discovery.md`（运行目录锁、服务发现生命周期 `S-07`、凭据复用 `S-08`、进程装配与设备初始化准备）；
  3. `state-projection-commits.md`（任务、设备与库存的原子提交契约，去除“写入器对同进程草稿重跑应用层全量重算与深比较”的冗余要求）。
- 用 `git rm` 删除被合并的旧微 `spec`，全量应用 **D6** 新术语与 **STC**，核对无断链后**单独提交方案 commit**。

##### 步骤 3A-2：持久化与运行时代码重构（代码 commit）
1. **落实 `D2`（`S-01` + `S-02` + 移除 `WeakMap` 防伪）**：
   - 在 `recover-runtime-journal.ts`、`runtime-journal-rollover.ts`、`tail-publication.ts`、`read-publication-chain.ts` 中移除私有 `WeakMap` 认领凭据，将持锁启动恢复与日切滚动的 5 遍全链重放 + 3 遍候选重读合并为单次全量读取验证 + 增量尾校验（`S-01`）。
   - 重构 `JournalWriter`（更名为 `AuthoritativeJournalStore`）与 `BusinessCommitState`：在线受控写入改为在串行队列内基于当前权威状态单次计算/核对版本号并落盘（`S-02`），裁撤或大幅收拢 29 个 `business-*-matching.ts` 镜像重算与整树 `sameValue` 比对。
2. **落实 `I-03`、`I-05`、`I-06`（持久化部分）、`I-09`（匹配器部分）、`I-12`、`S-07`、`S-08`**：
   - **I-03**：拆分 `JournalCodec` 轻量帧头绑定校验与 `encodeTrusted()`，删除 `validateDraft` 丢弃式假时间戳完整编码（消除单次 `commit()` 7 次 `canonicalJson` + 3 次 `JSON.parse` + 3 次 Ajv）；删除 `verifyLine()` L101 丢弃结果的 `canonicalJson`；重放时由 `verifyLine()` 直接产出收窄记录供 `ReplayHandler` 消费，跳过第 2–3 次重复 Ajv。
   - **I-05**：`BusinessCommitState` 冲突检查改为静态处理器表，拆分 `tasks`/`devices`/`inventories` 独立索引与 `factsByOperation`；区分对外拷贝 `read*` 与内部零拷贝 `peek*`/`has*`；4 个 Ledger `fork()` 对已深冻结对象仅浅拷贝 `Map`/`Set`；暴露 O(1) `lookupPriorCommit`；`ReconciliationCaseLedger` 改为单次 `prepare -> append -> publish`。
   - **I-06 / I-09**：清理剩余持久化逻辑中的无类型 `catch { return false; }`（仅捕获具名领域错误，不吞 `TypeError`）与子处理器首行冗余 `operation` 判断。
   - **I-12**：删除 `tail-publication.ts:205` 紧邻的重复 `readPublicationChain`；`readPublicationFile` 改用按块收集 + `Buffer.concat`（消除每次无条件 `Buffer.allocUnsafe(1 MiB)`）；`encodePublicationRecord` 直接返回 `{ bytes, record }` 省去反解析与 7–8 次连环 `structuredClone`；`TaskLogReader` 改用白名单对象构造替代逐行二次 Ajv；4 文件 9 处 `canonicalJson(a) === canonicalJson(b)` 改为 `sameValue`；优化 `canonicalJson` 标点与稠密数组热路径。
   - **S-07 / S-08**：取消 `discovery-publication.ts` 改名后第三次读回及 `stale-discovery-retirement.ts` 退役诊断文件改名后重读；`recoverRuntimeJournal` 与 `inspectInitializedRuntime` 增加 `authority?: CredentialAuthority` 参数复用已校验实例；合并 `runtime-simulated-device.ts` / `runtime-rack-preparation.ts` 重复的 `STATE SYSTEM` 查询。
3. **落实持久化与运行时命名（[typescript-naming-review.md](<typescript-naming-review.md>)）**：
   - `JournalWriter → AuthoritativeJournalStore`、`VisionReadyLedger → TitrationVisionState`、`PreparedTailPublication* → PreparedRecoveryPublication*`；
   - `CandidateFiles → StagedFileWriter`、`CandidatePreparations → AtomicFilePublisher`、`TailIsolationAttempt → TailQuarantineRunner`、`InitialPublicationAttempt → InitialPublicationRunner`；
   - `sealForRecovery() → finalizeForRecovery()`、`claim*() → take*()`、`BusinessCommitState.publish() → applyCommit()`、`TaskLogLines → TaskLogLineReader`；
   - `RecoveredWaitApplicationHost/Startup → RecoveredServiceApplicationHost/Startup`、`RuntimeWaitClock → RuntimeClock`、`RuntimeStorageStop → StorageFaultDeviceHalt`、`RuntimeLiquidPreparation.declare() → RuntimeMotionAndLiquidPreparation.resetLiquidState()`；
   - 修复 `DiscoveryPublication.retire()` 返回 `{ status: PublicationStatus.Retired }`（不再返回字面相反的 `Published`）。

---

#### 并行轨 3B：任务编排、动作执行与领域层（`domain/` + `application/`）

##### 步骤 3B-1：聚合动作与任务编排 `spec`（先独立创建方案 commit）
- 将 `shared-service/docs/spec/` 下属的清洗全系（52 份）、滴定（37 份）、滴加（31 份）、添加（19 份）、加水（17 份）、振荡（8 份）、启动（8 份）及命令/生命周期/执行上下文规格 **180+ 份微切片聚合为约 12–14 份高内聚领域规格**：
  - `command-and-task-lifecycle.md`（`ActionCommand`/`ActionRegistry` 9 类动作统一多态调度、唯一耐用设备事务骨架、单元边界暂停/取消/恢复、移除 `SupportedPlan` 白名单）；
  - `domain-objects-and-contexts.md`（含 `S-04` 固定 `acceptance_resources` 与视觉项目索引纳入 `ValidatedTaskDefinition`、单边界校验 `I-02`/`I-04`、提交后 O(1) 版本核对 `S-03`）；
  - `liquid-path-and-cleaning.md`（共享液路状态、三类清洗策略共用清洗引擎、**D8** 清洗完成清除 `invalidated_by`、**D5** 标注双泵 `PAR_SYRINGE_WATER` 与 `6.75 ml` 为旧固件参考默认值待实机核对）；
  - 各实验动作领域规格（`action-start-and-wait.md`、`action-uv-and-shake.md`、`action-water.md`、`action-add.md`、`action-dropwise.md`、`action-titrate.md`），其中：
    - `action-titrate.md` 写入 **D8** 先视觉项目就绪再取液下针的正序流程，并保留后置清洗、多内部终点、提前终点、运行期急刹、余液恢复的正式规格（标明增量功能在 Phase 5 接入）；
    - `action-dropwise.md` 写入 **D8** `post_clean_count > 0` 遇非空已知余液进入普通暂停等待处置。
- 用 `git rm` 删除被合并的 180+ 份旧微 `spec`，全量应用 **D6** 新术语与 **STC**，**单独提交方案 commit**。

##### 步骤 3B-2：固定任务保证与 `application/actions/` 浅基类收敛（代码 commit 1）
1. **落实 `I-02`、`S-04` 与领域层命名**：
   - 在 [validated-task.ts](<../shared-service/src/domain/validated-task.ts>) 新增 `ValidatedTaskDefinition.capture(entity, fixed?)`（首次单次校验直接返回 `{ definition, task }`，复用 `fixed` 时才调 `current()`），并在 `ValidatedTaskDefinition` 上缓存 `createAxes`、`acceptance_resources` 及只读视觉项目/模型索引（`S-04`，消除滴定每步重跑 `analyzeTaskAcceptanceResources` 与伪造回退任务）。
   - 上下文构造仅对可变 `device` 做拷贝，直接复用已冻结的 `task` 视图；全链路透传 `fixed?: ValidatedTaskDefinition`，消除同帧双次 `readTask`。
   - 领域层正名：`axis-quantization.ts` 中 `quantizeAxisMicroPosition → quantizeScaledAxisPosition`、`fixed-plan.ts` 中 `FixedPlan → NormalizedPlan`、`dose-allowance.ts` 中 `DoseAllowance → ExecutableDoseLimit`、`plan-analysis.ts` 中 `PlanAnalysisContext.add() → addIssue()`、`.liquidRequest() → recordLiquidRequest()`。
2. **落实 `I-16` 与 `application/actions/` 正名**：
   - 提取 `TransferValveContextBase`、`CleanValveContextBase`、`TransferPositionContextBase` 浅抽象基类，收敛 `application/actions/` 下 45+ 个高度重复的动作上下文文件；14 个定位子类支持 `fromParent(parent)` 避免二次构造父上下文。
   - 彻底清除 `Water*` 跨动作命名泄漏（`WaterPumpError → PumpContextError`、`WaterValveError → ValveContextError`、`WaterValveContext.at / valveAt → isAxisAtPosition`、`WaterPumpContext.path → liquidPath`）；
   - 将仅服务于 `Add` 的 `PreCleanContext` / `CleanPositionContext` / `CleanValveContext` / `PostCleanContext` 明确补齐 `Add` 前缀（或参数化为多动作共用清洗上下文）；
   - 将指代当前动作进度的 `*Parent` / `.parent` 统一更名为 `Active*Progress` / `.progress`（或 `.actionProgress`）。

##### 步骤 3B-3：`application/tasks/` 四步结构收敛 + 3 项逻辑纠偏 + 统一 `ActionRegistry`（代码 commit 2–3）
1. **消除二次分派 + 抽取统一耐用设备事务骨架（[shared-service-tasks-review.md](<shared-service-tasks-review.md>) 方向 1 & 3）**：
   - 将 `*ExecutorScope` 更名为 `*ExecutionPolicy`，直接持有 `createReservation`、`createQuery`、`prepareAdvance` 工厂，删除 `position-reservation.ts` 等 6 个中央全局路由文件。
   - 将 `position-executor.ts`、`valve-executor.ts`、`pump-executor.ts`、`intake-pump-executor.ts`、`clean-parallel-pump-executor.ts`、`startup-arm-executor.ts`、`uv-task-executor.ts`、`titration-segment-executor.ts` 收敛为统一的耐用设备事务执行骨架。
   - **在统一骨架内一次性完成**：
     - **`S-03`**：刷盘返回 `Durable` 后及结算前仅做 O(1) 版本号、`inflight_unit` 身份与 `storage_epoch`/`communication_generation` 核对，移除整树 `sameValue` 回读比对；
     - **`I-06`**：统一异常捕获策略（仅捕获具名领域/端口错误，删除无参吞错）；
     - **`I-07`**：每个 `await` 边界仅保留 1 次实时门禁复核，删除零 `await` 同步区间内的重复 `authorized(epoch)` 与重读；
     - **执行器正名**：内部 `type Stage → PreparedExecution`、消除 `stage.reservation.reservation` 同名嵌套（外层改为 `*EffectTransaction` 或内层字段改为 `reserveTransition`）、`receipt() → resolveDurableReceipt()`、`registration() → awaitAndRecordRegistration()`、拆分同名异义的 `currentReservation`（`isReservationCurrent` vs `readCurrentReservedUnit`）。
2. **合并 56 个薄执行器子类 + 4 个清洗壳并按子域建目录（方向 2）**：
   - 收拢 56 个薄执行器子类文件与 4 个清洗驱动壳文件，将 `application/tasks/` 按子域划分子目录（如 `core/`、`primitives/`、`cleaning/`、`transfer/`、`actions/` 或按动作子域组织）。
   - 31 个 `*-transition.ts` 的 `get resources()` 改为模块级冻结常量（`I-16`），纯标量小对象改用 `Object.freeze`。
3. **参数化同构子流程 + `I-04`/`I-08`/`I-09` + 3 项逻辑纠偏（方向 4 & D8）**：
   - 合并 `Water`、`Add`、`Dropwise`、`Titrate` 同构的 `IntakeLift`、`DispensePump` 与清洗 `Transition`/`Advance`。
   - **I-04**：取消中间纯构造层（Unit / Transition / 内部 `prepare*`）的 3–4 层连环 Ajv 与 `immutableCopy`，收拢到最外层草稿或提交边界单次校验；`RuntimeDeviceCommands.publish` 先按 `observation.kind` 轻量过滤再进投影。
   - **I-08 / I-09**：16 处内部定位调用传 `expected_dependencies: null` 省去 3 层 Ajv 与恒等自比对；4 个驱动的 `try { *PositionQueryContext.create(...) } catch` 改为轻量纯谓词；消除 `IntervalPumpHandler`、`TitrationSegmentExecutor.prepare`、`TitrationDoseDriver.afterSegment` 构造完整草稿后丢弃重算；`titrationSegmentAllowance` 延迟到超预算分支计算；删除 Schema 已固定的 `completed` 与闭合枚举 `Set`/`Object.hasOwn` 二次复核，合并分散在 27+ 文件的 `next*Version` 辅助函数。
   - **落地 D8 的 3 项既有流程逻辑纠偏**：
     1. **滴定启动正序化**：调整 `TitrationStartDriver` / 滴定启动流程，先完成视觉会话绑定、项目交付与就绪确认，再执行来源取液与目标管定位下针；
     2. **滴加后置清洗余液普通暂停**：调整 `prepareDropwiseBatchFinish` 与滴加驱动，当总量完成、`post_clean_count > 0` 且针筒有已知余液时，生成普通暂停决策（`TaskStatus.Paused`）而非抛 `PreconditionFailed` 阻塞；
     3. **清洗完成清除失效标记**：在清洗完成提交（独立清洗、前置清洗、后置清洗收尾）中将 `liquid_path.invalidated_by` 置回 `null`。
4. **顶层接入 `ActionRegistry` 多态调度并完成应用层正名（D1 第二步）**：
   - 将 9 类动作统一接入 `ActionRegistry`，由统一任务运行器按 `move_list[action_index]` 顺序驱动多动作序列，移除 `SupportedPlan` 白名单限制（更新关联测试）。
   - 完成应用层其余命名修正：`ReadOnlyServiceApplication → UnavailableServiceApplication`（或 `DiagnosticOnlyServiceApplication`）、`ServiceApplication.controlWait → controlTask`、` ServiceApplication.active/commits → activeTaskId/serializedStore`、`LocalTaskContext.localExecution → requireWaitExecution`、`LocalTaskRunner.frozen → blocked`（并消除单次 `execute` 4 次 `structuredClone`）、`StartupDriver.prepareArm → executeArm`、`TitrationRunDriver.prepareResume/prepareAtomicRevision → resume/reviseAndResume`、`TitrationRunStatus.Controlled → ControlInterrupted`、`LiftAfter → PostLift`、`CleanParallelContext.source/inventory/create → water_source/water_inventory/createPreClean`、`pausedDrugPosition → isPausableTransferStage`、`ServiceReconciliationSubmission.completed → toAdmissionExecution`、`RecoveryContext.stockOperations → inventoryUnresolvedOperationIds`、`DeviceStateContext.connected/protocol/version` 与 `ServiceTitrationManagement.paused` / `CleanDriver.ready` 改为 `assert*`/`require*`/`next*` 具名方法。

---

#### 并行轨 3C：Windows 平台适配层（`infrastructure/platform/`）

##### 步骤 3C-1：修订平台规格并删除失效 `intent`（先独立创建方案 commit）
- 整体修订 [windows-platform.md](<../shared-service/docs/spec/windows-platform.md>)：
  - 保留 Koffi Win32 目录独占锁、设备实例枚举与全局互斥体、独立服务进程启动及专用文件 Worker 架构；
  - 将 Worker 内的文件打开、读取、追加、同步与同目录原子发布改为基于 Node.js 标准 `fs` 的契约，删除手工 `NtCreateFile`/`NtSetInformationFile` x64 ABI 结构体偏移表、逐段父目录句柄常驻与 `STATUS_PENDING` 强引用隔离章节；
  - 写入 **S-06**（Worker 接收边界单次完成 `RuntimePath` 规范化、`expected_source` 与字节范围校验，内部传递已校验受控类型）与新类名 `FileSession*`。
- `git rm` 删除已失效的 [004-native-allocation-scope.md](<../shared-service/docs/intent/004-native-allocation-scope.md>)。
- 全量应用 **D6** 新术语与 **STC**，**单独提交方案 commit**。

##### 步骤 3C-2：平台层代码简化与重命名（代码 commit）
1. **落实 `D3` 与 `S-06`**：
   - 用 Node.js 标准 `fs`（`fs/promises` 或同步 `fs` 于 Worker 线程内）替换 `nt-relative-native.ts`、`nt-relative-file.ts`、`nt-publication-native.ts`、`nt-publication-file.ts`，并删除 `native-allocation-scope.ts` 及对应手工 NT 结构体测试。
   - 在 Worker 接收边界一次完成路径段校验与范围校验，删除主线程 → Worker → 后端 → 原语间的 4–5 重重复校验（`S-06`），删除 53 位打开 ID 溢出检查与 `read-session-worker` 包裹纯闭包工厂的无意义 `try/catch`（`I-15`）。
   - **I-09 平台部分**：删除 `runtime-read-session.ts` 4 处不可达 `!writable` 分支；将 `read-session-receipts.ts` 按操作泛型化，消除消费端重复判 `op`。
2. **落实平台层命名（[typescript-naming-review.md](<typescript-naming-review.md>)）**：
   - `ReadSession* → FileSession*`（`read-session-protocol.ts → file-session-protocol.ts`、`runtime-read-session.ts → runtime-file-session.ts`、`read-session-worker.ts → file-session-worker.ts`、`read-session-backend.ts → file-session-backend.ts`、`ReadBackendPhase → FileBackendPhase`）、`RuntimeAppendSession → RuntimeWritableFileSession`；
   - 拆分 `native-file-errors.ts` 中的 `Win32Operation` 为真实系统调用 `Win32ApiCall` 与内部校验码 `Win32ValidationErrorCode`；
   - *注*：若轨 3A 尚未合流，可在旧文件名处保留 1 行 re-export，合流后立即删除。

---

### Phase 4：`shared-service/docs/impl/` 并行聚合重写与全仓总收口

> **前置条件**：Phase 3 的 3A、3B、3C 代码均已合并并通过测试。此时代码目录结构与类名已完全稳定，编写 `impl/` 不会产生二次返工。

1. **步骤 4.1：按领域并行重写 `shared-service/docs/impl/`（可拆 3–4 路并行）**：
   - 用 `git rm` 清理 215 份旧微切片 `impl`（含 7 处 `../../../../contracts` 错误层级断链的文件），对应 Phase 3 聚合后的 `spec` 领域编写约 12–16 份高内聚 `impl` 文档（如持久化与恢复实现、Windows 平台与文件 Worker 实现、统一设备事务与任务调度实现、共用清洗与各动作状态机实现、视觉协作与人工核对实现）。
   - 只写当前真实模块职责、类关系、状态流转与算法细节；**严禁写入**单次测试通过用例数、轮次排错经过、Schema 计数、复杂度警告数或审查评语。
2. **步骤 4.2：单点串行总收口与全量验收**：
   - 重写精简 [docs/README.md](<../docs/README.md>)，对齐全部新文档路径。
   - 全仓扫描验证：
     - 相对路径链接有效性检查（确认 0 断链、0 外部本机绝对路径残留）；
     - **D6** 禁用旧术语扫描（确认 `私存`、`线上采用`、`新鲜快照`、`门禁`、`测试夹具`、`固定机器码`、`影子表`、`微逻辑`、`候选残留`、`合法哈希篡改` 等已清零）；
     - 运行全量工程检查：`npm run typecheck && npm run generate && npm run lint && npm run test && npm run test:lint`。
   - 创建 Phase 4 文档与收口 commit。

---

### Phase 5：按 `intent` 补齐未开发增量功能（在干净底座上逐项迭代）

Phase 1–4 验收通过后，代码库已完成全面瘦身且具备统一的 `ActionRegistry` 多态调度与单一耐用设备事务骨架。随后按以下顺序逐项独立推进 **D8** 切分的增量功能（每项严格遵守“微调确认 `spec` commit → 编码与测试 commit”）：

1. **迭代 5.1 — 滴定后置清洗与余液暂停恢复**：开放滴定 `post_clean_count > 0` 后置清洗执行；实现提前到达终点且针筒留有已知余液时的普通暂停、人工余液处置与恢复后衔接后置清洗/下一动作。
2. **迭代 5.2 — 滴定多终点、运行期急刹与视觉异常边界暂停**：支持单次滴定动作内多内部终点共用预算、提前自然终点（`vision_completed`）、运行期 `StopCommand` 触发 `ABORT` 受控急刹结算、C# 主动上报 `vision_unavailable` 时的有限段边界暂停，以及按配置自动启动或绑定外部 C# 视觉进程。
3. **迭代 5.3 — `Start` 动作完整设备准备**：在 `StartAction` 中根据后续 `move_list` 所需资源（`startup-resources.ts`），按需执行任务级控制板 `ENABLE`、已验证资源 `HOME` 回零与运动许可 `ARM`。
4. **迭代 5.4 — 持久化 90 天保留清理与非零恢复基线**：实现已完成且无未决影响任务的 90 天（可配置）到期检查，自动写入权威非零恢复基线并清理已被基线替代的旧日志段与任务详情。

---

## 四、执行 Agent 避坑核对表（Checklist）

- [ ] **禁止颠倒“结构合并”与“改名/去冗余”**：在轨 3B 中，必须先抽统一耐用事务骨架、删 6 个路由文件、合 56 个薄子类，再在新骨架上改名和实施 `S-03`/`I-06`/`I-07`，切勿在即将删除的 56 个薄子类和 8 份重复执行器上逐个改名。
- [ ] **禁止在旧微文档上打补丁**：在轨 3A/3B/3C 修改 `spec` 时，直接按领域合并为新文档并 `git rm` 旧微文档，切勿先去改 438 份旧微文档的术语再去合并。
- [ ] **严守分层依赖方向**（[scripts/lint.mjs](<../scripts/lint.mjs>)）：
  - `contracts/` 只能依赖 `@sinclair/typebox`、`ajv`、`ajv-formats` 及 `contracts/` 内部；
  - `shared-service/src/domain/` 只能依赖 `contracts/` 与 `domain/`；
  - `shared-service/src/ports/` 只能依赖 `contracts/` 与 `ports/`；
  - `shared-service/src/application/` 只能依赖 `contracts/`、`domain/`、`ports/` 与 `application/`（严禁直接 import `infrastructure/` 或 `service/`）；
  - 所有相对导入必须带显式 `.js` 扩展名。
- [ ] **严守函数圈复杂度与错误边界规则**（[scripts/lint-complexity.mjs](<../scripts/lint-complexity.mjs>)、[scripts/error-boundary-lint.mjs](<../scripts/error-boundary-lint.mjs>)）：
  - 抽取统一执行器骨架或合并状态转换时，按阶段拆分为职责清晰的私有/辅助方法，保持单函数 classic 圈复杂度 `<= 10`（硬上限 `20`，`tooling/lint/complexity-allowances.json` 保持为空）；
  - 内部固定错误码产生点必须使用所属领域原生 `enum` 或有限成员联合，不得放宽为 `string`。
