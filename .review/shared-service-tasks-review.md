# `shared-service/src/application/tasks` 架构与设计审查

审查对象：[shared-service/src/application/tasks](../shared-service/src/application/tasks)
依据规范：[AT1 与停止控制词汇表](../docs/spec/at1-glossary.md)、[TypeScript 枚举与静态分派](../docs/spec/typescript-domain-model.md)

## 一、规模与分布概览

[shared-service/src/application/tasks](../shared-service/src/application/tasks) 当前平铺了 **348 个 `.ts` 文件**（无子目录），合计 **17,414 行**，平均每个文件 **50 行**。其中：

- 文件行数分布：不足 30 行的文件 **155 个**；30~59 行的 **89 个**；60~149 行的 **91 个**；150 行及以上的 **13 个**。
- 导出成员统计：**240 个类**、**225 个函数**、**387 个类型/接口/枚举**。
- 业务前缀分布：`dropwise`（69）、`add`（46）、`titration`（44）、`water`（33）、清洗类 `clean`/`standalone`/`post`/`pre`（合计 80）、`startup`（10）、`shake`（9）、`uv`（8），其余为通用事务、任务控制、位置/阀/泵基础设施与滴定协作辅助文件。

---

## 二、文件与类的架构分类及职责

按调用链自顶向下，348 个文件可划分为 **6 个主要架构类别**及一组滴定专属业务模块：

```text
ServiceApplication
  ├─► 1. 任务受理 / 本地运行器 / 边界控制与故障暂停
  └─► 2. 动作与子流程编排器 (Driver + Stages + DriverContext/Scope/Runtime)
        └─► 3. 设备原子操作执行器 (Executor 基类 / 薄子类 / 特化执行器 + ExecutorScope)
              └─► 4. 预留路由器 (*-reservation.ts 静态工厂表)
                    └─► 5. 状态转换与提交草稿 (Transition / Advance / Draft / Commit)
                          └─► 6. 实时上下文、位置查询与类型定义 (Context / Query / Execution)
```

| 类别 | 数量估算 | 代表文件与类 | 核心职责与作用 |
|---|---:|---|---|
| **1. 任务受理、本地执行与边界控制** | 19 个文件 | [task-acceptance.ts](../shared-service/src/application/tasks/task-acceptance.ts)、[local-task-runner.ts](../shared-service/src/application/tasks/local-task-runner.ts)、[local-task-transition.ts](../shared-service/src/application/tasks/local-task-transition.ts)、[device-boundary-task-control.ts](../shared-service/src/application/tasks/device-boundary-task-control.ts)、[task-fault-pause.ts](../shared-service/src/application/tasks/task-fault-pause.ts) 及各动作 `*-task-control.ts` | 负责受理前的计划与资源预检；纯本地动作（如 `wait`）的串行队列推进；在设备边界落实暂停或取消；发生故障时执行任务锁定并暂停推进。 |
| **2. 动作与子流程编排器（Driver 层）** | 62 个文件（含 22 个 `*driver.ts`） | [add-driver.ts](../shared-service/src/application/tasks/add-driver.ts)、[dropwise-driver.ts](../shared-service/src/application/tasks/dropwise-driver.ts)、[water-driver.ts](../shared-service/src/application/tasks/water-driver.ts)、[dispense-driver.ts](../shared-service/src/application/tasks/dispense-driver.ts)、[clean-driver.ts](../shared-service/src/application/tasks/clean-driver.ts)、[titration-run-driver.ts](../shared-service/src/application/tasks/titration-run-driver.ts)、[shake-driver.ts](../shared-service/src/application/tasks/shake-driver.ts)、[startup-driver.ts](../shared-service/src/application/tasks/startup-driver.ts) 及配套 `*-stages.ts`、`*-driver-context.ts`、`*-driver-scope.ts`、`*-driver-runtime.ts` | 编排多阶段动作主循环（例如 `Add` 依次推进检查、前清洗、取液定位、吸液、目标定位、加液、后清洗、完成）。每步前后核对 `storage_epoch`、通信代次与任务/设备版本增量，并维护等待续跑会话（`continuation`）和边界暂停。 |
| **3. 设备原子操作执行器（Executor 层）** | 74 个文件（5 抽象基类 + 5 特化执行器 + 56 薄子类 + 8 Scope/Execution） | 抽象基类：[position-executor.ts](../shared-service/src/application/tasks/position-executor.ts)、[position-query-executor.ts](../shared-service/src/application/tasks/position-query-executor.ts)、[pump-executor.ts](../shared-service/src/application/tasks/pump-executor.ts)、[intake-pump-executor.ts](../shared-service/src/application/tasks/intake-pump-executor.ts)、[valve-executor.ts](../shared-service/src/application/tasks/valve-executor.ts)；特化执行器：[uv-task-executor.ts](../shared-service/src/application/tasks/uv-task-executor.ts)、[titration-segment-executor.ts](../shared-service/src/application/tasks/titration-segment-executor.ts)、[startup-arm-executor.ts](../shared-service/src/application/tasks/startup-arm-executor.ts)、[clean-parallel-pump-executor.ts](../shared-service/src/application/tasks/clean-parallel-pump-executor.ts)、[clean-wait-executor.ts](../shared-service/src/application/tasks/clean-wait-executor.ts)；薄子类如 [water-pump-executor.ts](../shared-service/src/application/tasks/water-pump-executor.ts) | 实现单条普通执行单元（设备原语或 PAR）的两阶段耐用事务闭环：检查门禁 → 提交预留（Reserve）并刷盘 → 复核预留一致 → 下发 AT1 请求 → 记录协议登记确认（A）→ 等待终态并落盘观察证据（R）→ 提交结算（Settle）。证据链断裂即锁定执行器。`*-executor-scope.ts` 负责约束当前执行器允许匹配的动作与阶段。 |
| **4. 预留路由器（Reservation Router）** | 6 个文件 | [position-reservation.ts](../shared-service/src/application/tasks/position-reservation.ts)（288 行）、[valve-reservation.ts](../shared-service/src/application/tasks/valve-reservation.ts)、[intake-pump-reservation.ts](../shared-service/src/application/tasks/intake-pump-reservation.ts)、[pump-reservation.ts](../shared-service/src/application/tasks/pump-reservation.ts)、[clean-parallel-reservation.ts](../shared-service/src/application/tasks/clean-parallel-reservation.ts)、[clean-wait-factory.ts](../shared-service/src/application/tasks/clean-wait-factory.ts) | 按当前任务的 `ActionType` 与子阶段做静态工厂表分派，将通用 `Executor` 调用路由至具体动作的 `Reservation`、`QueryContext` 或 `AdvanceDraft` 构造入口。 |
| **5. 状态转换与提交草稿（Transition / Draft / Commit）** | 114 个文件 | [water-pump-transition.ts](../shared-service/src/application/tasks/water-pump-transition.ts)、[add-dispense-pump-transition.ts](../shared-service/src/application/tasks/add-dispense-pump-transition.ts)、[add-intake-lift-transition.ts](../shared-service/src/application/tasks/add-intake-lift-transition.ts)、[add-intake-lift-advance.ts](../shared-service/src/application/tasks/add-intake-lift-advance.ts)、[pump-effect-draft.ts](../shared-service/src/application/tasks/pump-effect-draft.ts)、[add-inspection-commit.ts](../shared-service/src/application/tasks/add-inspection-commit.ts) 等 | 纯状态计算层。根据实时任务、设备与库存实体，生成写入权威事件日志的草稿：带设备副作用的 `Reservation`（Reserve 写入 `pending_unit_id` 与普通执行单元；Settle 扣减库存或滴定预算并推进阶段）以及无设备原语的逻辑提交（Inspection、Preparation、Advance、Completion）。 |
| **6. 实时上下文、查询与类型定义** | 58 个文件 | [add-intake-context.ts](../shared-service/src/application/tasks/add-intake-context.ts)、[add-dispense-pump-context.ts](../shared-service/src/application/tasks/add-dispense-pump-context.ts)、[position-query-support.ts](../shared-service/src/application/tasks/position-query-support.ts)、[water-pump-execution.ts](../shared-service/src/application/tasks/water-pump-execution.ts) 等 | 在每次决策前读取存储中的实时状态并复核前置条件，产出只读上下文供 `Transition` 与 `Driver` 使用，同时定义请求、结果、错误码与选项类型。 |
| **（附）滴定视觉与预算协作** | 14~15 个文件 | [titration-vision-session.ts](../shared-service/src/application/tasks/titration-vision-session.ts)、[titration-budget-revision.ts](../shared-service/src/application/tasks/titration-budget-revision.ts)、[titration-abort-settlement.ts](../shared-service/src/application/tasks/titration-abort-settlement.ts)、[prepare-vision-window.ts](../shared-service/src/application/tasks/prepare-vision-window.ts)、[prepare-titration-resume-window.ts](../shared-service/src/application/tasks/prepare-titration-resume-window.ts)、[resolve-titration-final-review.ts](../shared-service/src/application/tasks/resolve-titration-final-review.ts) 等 | 滴定专属领域流程：管理视觉上下文绑定、原子预算修订、受控急刹（ABORT）后的已知/未知占用结算、余量处理与终点复核。 |

---

## 三、过度设计评估

**总体结论**：核心耐用事务模型与安全核对机制是必要的本质复杂度，但在**文件切分粒度、横向复制方式、抽象方向选择与二次分派链路**上存在明显的过度设计与结构膨胀。

### 1. 必要的本质复杂度

- **Reserve → Dispatch → Observe → Settle 两阶段耐用事务**：确保串口下发、协议登记确认（A）、终态结果（R）核对与权威事件日志刷盘任一环节中断时，不会出现重复执行设备原语或库存/预算账实不一致。
- **纯状态计算与 I/O 执行分离**：使 `store.commitFromCurrent()` 可基于当前已持久化状态无副作用重算结算草稿，并利于对状态转换单独测试。
- **静态分派与决策前实时复核**：符合 [TypeScript 枚举与静态分派](../docs/spec/typescript-domain-model.md) 对类型关联、闭合类别分派及决策前复核实时状态的约束。

### 2. 明确的 5 项过度设计与结构膨胀问题

#### 问题 A：文件极端碎片化，且未遵循同职责小类合并规则

- 348 个文件全部平铺在同一目录，其中 155 个文件不足 30 行。
- **56 个薄执行器子类文件**与 **4 个清洗驱动壳文件**仅包含继承声明与单行 `super(...)` 调用，例如：
  - [water-pump-executor.ts](../shared-service/src/application/tasks/water-pump-executor.ts)（8 行）
  - [add-dispense-pump-executor.ts](../shared-service/src/application/tasks/add-dispense-pump-executor.ts)（10 行）
  - [post-clean-driver.ts](../shared-service/src/application/tasks/post-clean-driver.ts)（7 行）
  - [post-clean-intake-pump-executor.ts](../shared-service/src/application/tasks/post-clean-intake-pump-executor.ts)（8 行）
- [TypeScript 枚举与静态分派](../docs/spec/typescript-domain-model.md#L63) 规定“同一职责的小类集中在同一模块”。当前按每个子类独立成文件的方式放大了跨文件跳转与导入维护成本。

#### 问题 B：按“动作 × 阶段 × 设备原语”笛卡尔积复制实现

多个动作复用相同移液或清洗子流程，但每个组合仍各自维护整套 `executor`、`transition`、`advance`、`context`、`query` 文件：

- [water-pump-transition.ts](../shared-service/src/application/tasks/water-pump-transition.ts) 与 [add-dispense-pump-transition.ts](../shared-service/src/application/tasks/add-dispense-pump-transition.ts)（各 52 行）结构与核心逻辑高度一致；
- [add-intake-lift-transition.ts](../shared-service/src/application/tasks/add-intake-lift-transition.ts)（26 行）/[add-intake-lift-advance.ts](../shared-service/src/application/tasks/add-intake-lift-advance.ts)（13 行）与 [dropwise-intake-lift-transition.ts](../shared-service/src/application/tasks/dropwise-intake-lift-transition.ts)（26 行）/[dropwise-intake-lift-advance.ts](../shared-service/src/application/tasks/dropwise-intake-lift-advance.ts)（13 行）仅差异在动作前缀与上下文类型；
- [add-driver.ts](../shared-service/src/application/tasks/add-driver.ts)（57 行）与 [dropwise-driver.ts](../shared-service/src/application/tasks/dropwise-driver.ts)（61 行）的主循环控制结构几乎完全镜像。

#### 问题 C：抽象倒挂——耐用设备事务流水线重复实现 8 份

当前把 8~10 行的薄子类拆出大量文件，而真正核心且高度同构的 130~240 行设备事务状态机（预留提交 → 复核 → 下发 → 登记确认落盘 → 终态观测落盘 → 结算提交）却在 8 个执行器中重复编写：

- [pump-executor.ts](../shared-service/src/application/tasks/pump-executor.ts)（132 行）
- [valve-executor.ts](../shared-service/src/application/tasks/valve-executor.ts)（133 行）
- [intake-pump-executor.ts](../shared-service/src/application/tasks/intake-pump-executor.ts)（140 行）
- [clean-parallel-pump-executor.ts](../shared-service/src/application/tasks/clean-parallel-pump-executor.ts)（133 行）
- [startup-arm-executor.ts](../shared-service/src/application/tasks/startup-arm-executor.ts)（137 行）
- [position-executor.ts](../shared-service/src/application/tasks/position-executor.ts)（204 行）
- [uv-task-executor.ts](../shared-service/src/application/tasks/uv-task-executor.ts)（235 行）
- [titration-segment-executor.ts](../shared-service/src/application/tasks/titration-segment-executor.ts)（239 行）

共性持久化门禁、通信代次校验或重试/锁定策略调整时，必须同步维护多处相似实现。

#### 问题 D：多余的“具体执行器 → 全局静态工厂表”二次分派

以 `AddDispensePumpExecutor` 为例，调用路径存在逆向绕回：

1. [add-dispense-driver.ts](../shared-service/src/application/tasks/add-dispense-driver.ts) 显式创建绑定了 `addDispensePumpScope` 的 `AddDispensePumpExecutor`；
2. 父类 [pump-executor.ts](../shared-service/src/application/tasks/pump-executor.ts#L50) 未直接向 `scope` 获取预留构造能力，而是调用全局函数 `createPumpReservation(context)`；
3. [pump-reservation.ts](../shared-service/src/application/tasks/pump-reservation.ts) 再依据 `ActionType` 与 `AddStage` 两级静态工厂表重新路由回 `AddDispensePumpReservation`。

位置原语的同类中央枢纽更庞大：[position-reservation.ts](../shared-service/src/application/tasks/position-reservation.ts)（288 行）与 [position-executor-scope.ts](../shared-service/src/application/tasks/position-executor-scope.ts)（272 行）集中耦合了全流程几乎所有动作的位置阶段。调用方装配执行器时已明确目标策略，由 `Scope` 直接持有构造入口即可消除这层反查。

#### 问题 E：增量演进残留的命名泄漏与局部样板膨胀

- **命名泄漏**：`Add`、`Dropwise`、`PostClean` 等动作仍广泛引用以 `Water` 命名的选项与错误类型（如 `WaterPumpExecutorOptions`、`WaterPositionError`、`WaterDispenseExecutorOptions`、`WaterValveExecutionCode`），反映出在初始 `Water` 实现上横向复制扩展时未抽离公共命名。
- **样板膨胀**：[pump-reservation.ts](../shared-service/src/application/tasks/pump-reservation.ts#L36-L45) 为各自仅有 1 个有效阶段的 `AddStage` 和 `DropwiseStage` 分别构造了 8 项穷举表（其中 7 项为 `unsupported`）及多层包装类；各执行器类型模块也重复声明了结构高度相近的 14 项存储/通信/观测错误枚举。

---

## 四、收敛改进方向（按收益排序）

在不改变外部接口与耐用事务语义的前提下，建议按以下顺序推进收敛：

1. **消除二次分派**：由具体 `ExecutorScope`（策略对象）直接提供 `createReservation`、`createQuery`、`prepareAdvance`，移除 [position-reservation.ts](../shared-service/src/application/tasks/position-reservation.ts) 等 6 个全局中央路由文件，解耦跨动作依赖。
2. **合并同职责小类并按子域建目录**：按 [TypeScript 枚举与静态分派](../docs/spec/typescript-domain-model.md#L63) 收拢 56 个薄执行器子类文件，并将平铺的 348 个文件按子域划分目录（如通用设备事务、位置/泵/阀原语、各动作编排）。
3. **抽取统一耐用设备事务骨架**：将 `Pump`、`Valve`、`IntakePump`、`Position`、`ParallelPump`、`StartupArm` 共有的 Reserve → Submit → RecordRegistered → RecordObservation → Settle 流程收敛为统一事务执行模板，通过窄策略接口注入各原语差异。
4. **参数化同构子流程状态转换**：针对 `Water`、`Add`、`Dropwise`、`Titrate` 共享的移液与清洗阶段（如 `IntakeLift`、`DispensePump`），通过字段读写适配器合并重复的 `Transition` 与 `Advance` 实现，消除动作维度的成倍复制。
