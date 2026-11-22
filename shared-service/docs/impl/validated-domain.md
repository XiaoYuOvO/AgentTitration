# 固定任务、执行上下文与错误边界

服务在受理或恢复时建立任务固定定义。一次执行使用该定义解释计划，再用本次任务、设备和库存判断当前能否执行。固定与实时数据的责任见[固定任务与执行上下文规格](<../spec/domain-objects-and-contexts.md>)。

## 固定定义与发布视图

受理入口将各动作的默认参数写入展开后的计划，校验任务所需资源，构造任务实体。`ValidatedTaskDefinition.accepted` 捕获任务 ID、计划、快照、动作 ID 列表和受理资源，复制并深冻结固定数据。构造器由快照生成轴换算对象，按项目 ID 和版本索引滴定项目，并为项目索引终点所用模型。后续动作按受理版本查项目和模型。[受理入口](<../../src/application/tasks/core/task-acceptance.ts>)、[计划展开](<../../src/domain/fixed-plan.ts>)、[固定定义](<../../src/domain/validated-task.ts>)

`capture` 接受未知输入，先验证任务实体 Schema；已通过持久化结构校验的替换走 `capturePublished`。首次捕获检查实体 ID 与任务 ID、动作 ID 数量与计划长度。有滴定动作时还须验证受理资源及引用。已有定义时检查固定字段一致性，只为新版本复制并冻结动态字段，再复用原计划、快照、动作 ID 和资源对象。弱引用索引按已发布任务视图和计划对象查找固定定义。[固定定义](<../../src/domain/validated-task.ts>)、[受理资源核对](<../../src/domain/task-acceptance-resources.ts>)、[发布入口](<../../src/infrastructure/persistence/business-commit-state.ts>)

## 当前状态与执行身份

普通读取返回实体副本；执行器可通过写入器的 `peekTask`、`peekDevice`、`peekInventory` 取得受控、已冻结的发布视图。`matchesPublishedEntity` 对这些视图比较实体种类、ID 和版本；对任务还核对任务版本、状态、进度序号、动作下标、计划修订、取消意图、暂停和在途单元身份。其他来源的实体使用内容比较。[视图身份](<../../src/domain/published-entity.ts>)、[写入器的读取接口](<../../src/infrastructure/persistence/journal-writer.ts>)

定位、阀和泵的上下文按本次动作取当前阶段、来源、设备版本、在途单元和所需能力。以定位为例，固定定义按快照解析位置，当前设备提供参考和已知位置；执行事务在预留和发送之间复核发布实体与实时前提。设备结算引用自己的预留和原始观测，见[预留与原始证据](<journal-storage.md#预留与原始证据>)。[定位上下文](<../../src/application/actions/transfer/transfer-position-context-base.ts>)、[设备事务](<../../src/application/tasks/primitives/durable-device-transaction.ts>)

## 坐标与剂量计算

X、Y、Z 和相机轴由各自的 `Axis` 子类持有固定资源参数，坐标最多保留六位小数。换算保留请求坐标、整数目标步数与量化后的坐标；Z 轴另处理深度约束。来源与目标位置复用同一组轴对象解析。[轴定义](<../../src/domain/axis.ts>)、[位置解析](<../../src/domain/transfer-location.ts>)

剂量运算将十进制毫升转换为整数纳升，再用固定标定转换为整数泵步。按实际确认步数换算的名义体积用分子、分母保存。库存加减约分并拒绝负余额。滴加分份取相邻累计步数的差，末份可接续到原总步数。[精确数值](<../../src/domain/numeric.ts>)、[滴加分份](<../../src/domain/dropwise-portion.ts>)

## 错误边界

本地任务运行器按状态返回判别联合。普通拒绝携带运行器、状态转换或写入拒绝码；进入阻塞时只接受阻塞原因，底层 `StorageFault` 另放在 `fault`。UV 执行器同样按预留、设备登记和结算发生的阶段，区分普通拒绝和阻塞。服务和 CLI 在各自边界把内部错误映射到公开结果。[本地任务运行器](<../../src/application/tasks/actions/local-task-runner.ts>)、[UV 执行器](<../../src/application/tasks/actions/uv-task-executor.ts>)、[公开错误归属](<../spec/error-code-boundaries.md>)

持久化写入器的本地故障阶段分为序号分配、追加、同步与换段发布。文件会话回执分别保存操作、失败阶段、平台错误、系统原始错误码及写入结果。读取器会为同时发生的关闭失败保留独立字段，使调用方仍能定位首个失败步骤。内部产生的错误使用所属枚举，跨平台的操作系统错误值以原值进入公共诊断。[日志写入故障](<../../src/infrastructure/persistence/journal-writer.ts>)、[平台回执](<../../src/infrastructure/platform/file-session-receipts.ts>)、[公用文件读取入口](<../../src/infrastructure/persistence/read-publication-file.ts>)
