# Axis 领域对象与执行校验边界

## 依据与模块

本规格落实[Axis 要求](<../intent/002-axis-domain-model.md>)与[执行前置校验要求](<../intent/003-validated-execution-contexts.md>)。枚举和分派遵守[TypeScript 领域模型](<../../../docs/spec/typescript-domain-model.md>)。

Axis 类、纯集合查询与固定任务数据规则位于 domain。阶段上下文与动作决策校验位于 application。类实例不进入传输数据、快照或日志。

## Axis

抽象 Axis 绑定只读轴标识与固定参数。XAxis、YAxis、ZAxis、CameraAxis 分别定义具体类。AxisId 是 DeviceResource 的 X、Y、Z、Camera 成员子集。Axes 静态只读表保留每个标识与具体子类的关联。

AxisProfile 包含 logic_to_steps、direction、min_position 与 max_position。构造器复制并冻结这些参数，包括嵌套比例。每份快照创建独立轴对象，服务配置更新不修改已有任务的轴参数。

### 方法与结果

| 接口 | 契约 |
|---|---|
| createAxes(profiles: SimulationSnapshot["resource_profiles"]): Axes | 从同一快照构造 4 个具体轴实例 |
| Axis.parseCoordinate(value: unknown): AxisValidationResult<bigint> | 检查坐标精度，返回整数微逻辑坐标 |
| Axis.validatePosition(requested: bigint): AxisValidationResult<AxisQuantization> | 按绑定比例与方向量化，并检查行程 |
| ZAxis.validateDepth(requested: bigint): AxisValidationResult<AxisQuantization> | 检查下针深度，保留正深度不足 1 脉冲的拒绝规则 |

普通 Z 坐标调用 validatePosition，下针深度调用 validateDepth。基类复用精度转换、精确量化和行程算法。ZAxis 通过 override 增加深度规则。

AxisValidationResult<T> 是只读判别联合：

- valid=true 时返回 value: T。
- valid=false 时返回只读 issues 数组。

AxisValidationIssue 包含 code 与 message。code 使用 AxisValidationCode，技术值为 INVALID_PRECISION、ZERO_STEPS、OUT_OF_RANGE。量化诊断可包含 requested_scaled_coordinate、target_steps、min_position 和 max_position。bigint 诊断值在 JSON 边界转换为规范文本。

预期坐标输入错误通过结构化结果报告。底层数值算法继续使用领域异常。字段路径与错误列表由布局或计划分析调用方维护。

### 数值与调用顺序

坐标规则遵守[数值契约](<../../../docs/spec/numeric-contract.md#来源与轴位置>)：

- 坐标最多保留 6 位小数，沿用旧逻辑单位。
- 网格乘加与目标检查使用 bigint 微逻辑坐标，中间不转回 number。
- 量化取最近整数脉冲，距离相同时远离 0 取整。
- 方向、比例和行程取绑定快照参数，行程包含端点。
- 正下针深度量化为 0 时先记录 ZERO_STEPS，再检查行程。

布局在引用有歧义时仍检查精度，按原条件跳过依赖该引用的目标检查。调用方继续负责容量、引用唯一性与网格实体关联。配置范围自身无效时，配置校验继续汇总错误，轴构造器不提前中止整批校验。

计划分析复用 ZAxis 深度规则。运动构造、通信与调度仍由原模块负责。

## 固定任务保证

ValidatedTaskDefinition 保存固定计划、快照和动作身份。类使用私有构造器，通过工厂建立固定数据保证。

| 接口 | 契约 |
|---|---|
| ValidatedTaskDefinition.create(entity: unknown): ValidatedTaskDefinition 或 undefined | 校验完整任务及身份关联，复制并冻结固定数据；无效时返回 undefined |
| definition.current(entity: unknown): SimulationTaskEntity 或 undefined | 校验动态任务字段，拒绝任务身份或固定内容漂移，返回隔离的只读任务视图 |

固定计划与快照在受理或恢复边界验证。执行装配时通过工厂封装固定数据保证，并随该任务保留。恢复从持久化数据重新构造保证，日志不保存“已验证”标记。current 比较实际固定内容，不能只凭相同 content_hash 接受漂移数据。

本地 Runner 在构造时保存 definition。UV Executor 在本次执行开始时建立 definition，预留与结算复用该定义。公开纯转换入口未收到 definition 时，通过工厂建立保证。

每次决策前读取并检查以下实时数据：

- 当前任务状态、动作位置、进度与管理版本。
- 库存余额、预留和批次关联。
- 设备状态、能力与未决影响。
- 通信代次与存储代次。
- 本次执行身份与输入事实的关联。

异步等待后重读决策所需状态，重新建立阶段上下文。提交边界继续检查版本与代次。

## 专用上下文

上下文使用私有构造的只读类，由受控工厂创建。只读保证覆盖内部引用与数组，外部别名不能修改已确认对象。

| 工厂或方法 | 返回值与职责 |
|---|---|
| LocalTaskContext.create(input, operation, definition?) | 返回 LocalTaskContext，确认任务、动作与进度关联、操作结构和时间关系 |
| WaitAdvanceContext.create(local, registry, node_id) | 返回 WaitAdvanceContext，先检查本地执行条件，再解析等待实现；仅新建进度时校验其输出 |
| WaitAdvanceContext.decide() | 返回 WaitDecision 或 DoneDecision，校验动作输出与截止点关系 |
| UvActionContext.create(action, progress, input, definition?) | 返回 UvActionContext，确认身份、阶段、固定计划量与已筛选终态事实 |
| UvInspectContext.create(base) | 返回 UvInspectContext 或 PauseDecision，解析来源、预算、库存、设备与运动条件 |
| UvCompletionContext.create(base) | 返回 UvCompletionContext 或 PauseDecision，核对完成事实与确认量 |
| UvSettlementContext.create(input, dispatch, saved, definition?) | 返回 UvSettlementContext，一次确认预留、来源预算、设备基线与已保存事实，保存匹配对象及计算量 |

definition? 表示可选的 ValidatedTaskDefinition。UV 基础工厂的 action 与 progress 分别使用 ActionOf<ActionType.Uv> 和 UvProgress。原始 input 使用 ActionContext；local 与 base 分别为已经构造的 LocalTaskContext 和 UvActionContext。

transitionLocalTask(context, operation, registry, definition?) 先构造 LocalTaskContext，再调用 transitionValidatedLocalTask(context, registry)。两入口均返回 LocalTaskTransition 或 null。

UvAction.next(action, progress, context, definition?) 先构造 UvActionContext，再进入阶段工厂。nextValidated、nextInspect 与私有 finish 分别接收基础、inspect 与 completion 上下文。UV 预留与结算通过可选 definition 参数复用固定保证。

finish 直接取得已确认的执行身份。终态筛选返回收窄类型，后续只核对事实数量、具体操作与确认量。

completion 不要求设备重新满足发送运动的就绪条件。内部阶段直接使用工厂解析的对象，不重复查询来源、预算或库存。

settleUvTask 先建立 UvSettlementContext，再构造任务、设备和库存的三个替换候选。工厂先确认固定任务仍有效，再按以下范围校验本次结算：

- 当前单 UV 任务、预留单元及进度关联。
- 执行身份、派发绑定及通信代次。
- 计划脉冲、预留成员、来源、预算及库存关联。
- 事实与刷盘回执关联、成功终态及完整确认量。
- 设备预留基线、资源版本和目标位置范围。

工厂返回已匹配对象、总脉冲、有符号增量、目标位置及库存扣减量。候选构造直接使用上下文，不重新调用 UvAction.next。动作完成结果由普通完成路径与结算路径共用纯构造函数。结算边界仅校验该输出一次，并保留现有领域错误码。

Schema 已保证的固定判别、元组长度及成员索引不再次判断。剩余跨对象等值关系按校验范围拆分。每个函数遵守[圈复杂度要求](<../../../docs/spec/engineering-delivery.md#圈复杂度>)。

上下文只保证本次决策前提，不直接发布、派发或写入。内部候选与已提交状态分别处理。

## 唯一匹配

findUnique<T>(values: readonly T[], predicate: (value: T) => boolean): T 或 undefined 是纯查询函数。恰好匹配 1 项时返回原对象；无匹配或重复匹配时返回 undefined。领域失败由调用方决定。

| 对象 | 唯一查询条件 | 查询后的检查 |
|---|---|---|
| 来源 | source_id 匹配绑定且 active=true | 来源适用性 |
| 预算 | action_id 与 action_index 匹配 | 金额、标定、已用与预留量 |
| 库存 | value.source_id 匹配来源 | 结构、批次、已知状态、未决影响与可用量 |

查询与可用性检查分别执行，避免有效项掩盖同身份重复项。UV inspect 先检查来源与预算，再检查库存、设备和运动限制，保留暂停原因的优先级。

首批复用范围为 UV 的 sources、budgets 和 inventories。已经建立且仍有效的唯一索引可直接查询。固定成员数量与唯一匹配分别表达。

## 校验分类与失败

分类方法维护一组共同业务前提，并返回已解析对象或计算结果。

| 本地任务分类 | 检查内容 |
|---|---|
| 结构与身份 | 信封、任务 ID、动作数组与下标、进度及暂停关联 |
| 操作与管理版本 | 操作输入、操作身份和预期 task_version |
| 时间关系 | 当前与历史时间、截止点顺序和可表达范围 |
| 本地执行条件 | 取消意图、在途单元、pending、完成标记与开始时间 |
| 管理条件 | 可暂停状态、手动暂停、锁定、允许操作与待处置项 |
| 等待决策 | 初始进度、稳定截止点、下一进度与完成时间 |
| 候选提交 | 预算预留、实际递增版本上限与候选结构 |

| UV 分类 | 检查内容 |
|---|---|
| 身份与进度 | 当前动作、执行身份、节点与可推进阶段 |
| 计划量 | 固定标定、请求体积与总脉冲一致性 |
| 来源与预算 | 唯一来源、预算身份、标定和已用及预留量 |
| 库存 | 批次、已知状态、未决影响与精确可用量 |
| 设备就绪 | 通信、许可、模式、参考、位置、停止、版本与能力 |
| 运动限制 | 有符号脉冲范围、单段上限、实时目标、速度与期限 |
| 完成事实 | 事实数量、原操作关联、终态与完整确认量 |

无效身份或损坏进度抛具名领域错误。合法输入因业务条件不足而暂停或拒绝时，保留业务结果。本地无需推进时返回 null。

不可推进状态的 advance 保留空候选。非零预算预留只阻止实际候选。管理版本按出队后的当前任务判断，版本冲突优先于后续执行条件检查。等待恢复沿用原截止点。

## 输出与提交

动作输出在应用层边界校验结构、身份与合法阶段变化。等待推进由 WaitAdvanceContext.decide 校验；UV 预留和结算分别调用 validateUvActionDecision。结算直接校验共用构造函数生成的完成结果。Executor 复用校验结果，不对同一输出重复完整校验。

动作子类可覆写行为，输入保证不能替代输出校验。已有进度通过入口结构与身份检查后，内部不再重复相同校验；新建进度仍检查动作输出。Schema 已固定的动作字面量不再次判断。

提交边界校验完整候选、实际递增版本和持久化规则。设备事实与业务结算继续以刷盘结果为依据。内部候选通过输出校验和刷盘后，才对查询可见。

## 验证

Axis 验证精度、方向、取整、行程、正深度和固定参数独立性。上下文验证损坏输入、外部修改隔离与动态状态重检。

复用等待生命周期与 UV 预留结算主路径，保留以下回归：

- 暂停、恢复、取消、等待完成与无变化候选。
- 库存不足、未 ARM 和原暂停原因。
- 错误或缺失事实不能成功结算。
- 错误动作输出在发布前拒绝。
- 异步等待后的状态变化不能沿用旧上下文保证。

测试遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)的关键功能范围和 3 轮上限。
