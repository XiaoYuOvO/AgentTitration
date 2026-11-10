# 领域对象与执行上下文实现

本实现对应[Axis 与上下文规格](<../spec/domain-objects-and-contexts.md>)、[TypeScript 领域模型](<../../../docs/spec/typescript-domain-model.md>)和[Windows 原生文件原语](<../spec/windows-platform.md#原生文件原语>)。

## 枚举与静态分派

公共类别由 [contracts](<../../../contracts/src/index.ts>) 中的原生枚举定义。TypeBox 完整集合引用枚举，具体变体引用单个成员。ActionType 保存英文业务值，[动作模型](<../../../contracts/src/plan.ts>)另提供中文名称查询与取值解析。

处理器在模块或构造器中一次装配。动作注册表的缺省表与构造参数均覆盖 Wait 和 UV。本地转换只解析 Wait。服务使用固定计划驱动表，默认支持全等待和单 UV，正式宿主显式装配[单加水](<runtime-water-service.md>)。

原生命令参数表覆盖 NativeOperation 成员，SYNC 描述独立维护。结果表只覆盖已实现的非拒绝结果。其他操作仍可解析统一拒绝头，未实现的成功载荷不会因此变为受支持。

| 职责 | 实现入口 |
|---|---|
| 动作与进度关联 | [ActionCommand](<../../src/application/actions/action-command.ts>)、[ActionRegistry](<../../src/application/actions/action-registry.ts>) |
| 计划分析与缺省值 | [计划分析](<../../src/domain/plan-analysis.ts>)、[固定计划](<../../src/domain/fixed-plan.ts>) |
| 参数编码与结果解析 | [原生命令](<../../src/infrastructure/device/native-command.ts>)、[结果处理器](<../../src/infrastructure/device/result-handler.ts>) |
| 帧与结果观测 | [帧处理器](<../../src/infrastructure/device/at1-frame-handlers.ts>)、[结果观测器](<../../src/infrastructure/device/at1-result-observers.ts>) |
| 文件会话操作 | [文件 Worker](<../../src/infrastructure/platform/read-session-worker.ts>) |
| 模拟设备操作 | [模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>) |
| 查询、驱动与权限 | [服务应用](<../../src/application/service-application.ts>)、[任务驱动](<../../src/application/service-task-drivers.ts>)、[用途权限](<../../src/service/credentials.ts>) |
| 管理命令 | [CLI](<../../src/cli.ts>) |
| 日志事件校验 | [JournalCodec](<../../src/infrastructure/persistence/journal-codec.ts>) |

[枚举检查](<../../../scripts/enum-lint.mjs>)结合语法和类型上下文识别确定的裸字面量。测试的独立序列化期望保留文本；非法输入不被改写为有效枚举成员。共享物理依据在[物理状态](<../../../contracts/src/physical-state.ts>)中定义，库存契约单向引用该模块。

## Axis

[Axis](<../../src/domain/axis.ts>)复制并冻结比例、方向与行程。XAxis、YAxis、ZAxis 和 CameraAxis 由 createAxes 构造为完整只读表，每份快照取得独立实例。

parseCoordinate 返回 bigint 微逻辑坐标或精度错误。validatePosition 返回精确量化结果或行程错误；ZAxis.validateDepth 先记录正深度不足 1 脉冲，再检查行程。调用方负责补 JSON Pointer 并汇总错误。

[布局校验](<../../src/domain/simulation-snapshot-layout.ts>)沿用整数网格计算和引用歧义的跳过规则。[计划分析](<../../src/domain/plan-analysis.ts>)复用 ZAxis 深度规则。

## 固定任务与本次决策

[ValidatedTaskDefinition.create](<../../src/domain/validated-task.ts>)校验完整任务，复制并冻结固定计划、快照和动作身份。本地 Runner 在构造时保存该定义，UV Executor 在本次执行入口创建该定义。预留与结算复用同一定义。

current 每次校验[动态任务结构](<../../../contracts/src/task-runtime-schema.ts>)，并拒绝固定内容漂移。相同 content_hash 不能覆盖实际内容差异。持久化恢复入口仍待装配；恢复时重新构造固定保证的要求见[固定任务规格](<../spec/domain-objects-and-contexts.md#固定任务保证>)。

[本地任务上下文](<../../src/application/tasks/local-task-context.ts>)由私有构造器和工厂建立。本地转换按推进、暂停、恢复和取消操作分派。不可推进时保留空候选，管理版本冲突保持原优先级。等待恢复沿用原截止点。

[UV 上下文](<../../src/application/actions/uv-context.ts>)分为基础、inspect 和 completion。inspect 先唯一匹配来源与预算，再检查预算金额与标定。预算通过后，唯一匹配库存并检查批次、已知状态与可用量，最后检查设备与运动限制。

completion 核对对应事实和确认量，不要求再次运动的就绪条件。[findUnique](<../../src/domain/collections.ts>)只返回恰好一项的原对象，失败原因由调用方决定。

[UV 结算上下文](<../../src/application/tasks/uv-settlement-context.ts>)通过私有构造器建立。create 复用固定任务定义，再按预留、身份、来源、预算、库存、事实和位置范围检查实时数据。上下文复制并冻结已解析对象，保存脉冲、目标位置和名义扣减量。

[结算入口](<../../src/application/tasks/uv-task-settle.ts>)建立上下文后，分别构造设备、库存和任务候选。结算直接使用已确认的完成事实。[UV 完成结果](<../../src/application/actions/uv-completion.ts>)由普通完成路径和结算路径共用构造函数。结算不再重建动作上下文或再次筛选事实。

[等待推进](<../../src/application/tasks/local-task-context.ts>)的 decide 校验动作输出与截止点关系。已有进度复用入口保证，仅新建进度时校验初始输出。[UV 输出校验](<../../src/application/actions/validated-uv-decision.ts>)在预留和结算边界分别校验动作输出一次。函数复杂度检查见[代码质量工具](<../../../docs/impl/code-quality.md>)。

Runner 和 Executor 在每次决策前读取动态上下文，异步等待后重读决策所需状态。提交继续核对版本与代次。UV 预留、输出和执行器的阶段划分见[复杂度治理实现](<complexity-reduction.md#uv>)。

## 原生内存登记

[NativeAllocationScope](<../../src/infrastructure/platform/native-allocation-scope.ts>)集中分配登记与反序释放。释放成功后才移除登记，释放异常时保留未释放项。[相对打开绑定](<../../src/infrastructure/platform/nt-relative-native.ts>)与[相对发布绑定](<../../src/infrastructure/platform/nt-publication-native.ts>)继续负责 ABI 参数和原生调用状态。未决调用保留参数与借入句柄，生命周期由原适配器决定。

## 验证入口

[Axis 测试](<../../tests/domain/axis-domain.test.ts>)覆盖精度、方向、取整、行程、深度和固定参数隔离。[上下文测试](<../../tests/application/validated-context.test.ts>)覆盖损坏输入、冻结独立性与动态重检。[内存登记测试](<../../tests/platform/native-allocation-scope.test.ts>)覆盖释放顺序和异常保留。

等待生命周期、UV 预留与结算、真实文件 Worker、模拟 Pico 和 HTTP/CLI 测试继续验证原调用路径。代码完成后等待本轮人工复审，其余 M1 功能保持后续接入状态。
