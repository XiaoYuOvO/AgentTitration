# 定位两实体日志提交

加水、前置清洗、[独立清洗](<standalone-clean-position-transition.md>)、[添加来源定位](<add-source-position.md>)和[振荡半程](<shake-transition.md>)的预留与成功结算已接入模拟写入器及重放，遵守[定位提交规格](<../spec/state-projection-commits.md>)。提交更新任务和设备，库存及液路保持原值。服务准入遵守[显式装配](<service-water.md>)。

## 草稿与运行校验

[定位草稿装配](<../../src/application/tasks/position-effect-draft.ts>)组合候选、提交 UUID、关联身份和时间。输出通过闭合 Schema，并独立复制和冻结。

[业务契约](<../../../contracts/src/simulation-commit.ts>)保存 position 操作的 reserve、settle 分支。changes 固定为任务、设备两个替换值。结算只接受一个观测事件，动作完成结果固定为空。原 advance 三实体格式保持原样。

[分支校验器](<../../src/infrastructure/persistence/effect-operation-validation.ts>)在装配时创建完整静态表。UV、定位、零位移和[阀提交](<valve-effect-commit.md>)分别编译及预热完整输入 Schema。业务操作只用于选择分支，未知操作直接拒绝。

[草稿边界](<../../src/infrastructure/persistence/business-commit-validation.ts>)与[记录 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)复用分支校验器。分支编译避免大型 Ajv 联合函数的栈溢出。公开合并 Schema 保留完整契约。

## 私存重算与发布

[定位匹配](<../../src/infrastructure/persistence/business-position-matching.ts>)使用 PositionEffectContext 校验实体及动作身份。预留和结算分别由具体处理器负责，阶段通过静态完整表分派。

预留从当前私存任务和设备调用[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)。water 选择加水构造器，clean 选择[独立清洗构造器](<standalone-clean-position-transition.md>)。add 再按父阶段分派，PreClean 选择清洗构造器，Source 选择来源构造器。Aspirate 选择[取液后安全抬针](<add-intake-lift.md>)的专用构造器。Target 选择[目标管定位](<add-target-position.md>)的专用构造器。Dispense 选择[排液后安全抬针](<add-dispense-lift.md>)的专用构造器。PostClean 按清洗阶段选择[初始定位](<post-clean-position.md>)或[末次抬针](<post-clean-lift-after.md>)。shake 选择[振荡半程构造器](<shake-transition.md>)，保存固定起点并按成功回程增加循环数。[Accepted 振荡启动](<shake-start.md>)由预留单元提供父节点身份，首次预留与成功结算均从私存真实基值重建。其余动作及添加阶段拒绝定位预留。具体构造器继续核对父进度及固定阶段。

任何任务已有在途单元时，新增定位预留被拒绝。所有实体替换、事实输入和结算键须与重算结果相同。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在准备时捕获运动前基值。同步成功后，实体和结算索引一起发布。基值只来自私存实体，调用方无法通过草稿提交基值。

结算从原预留基值通过同一工厂重建候选对象，再使用私存观测重算。[单成员事实关联](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)核对原预留、命令、成员、资源及固定快照哈希。发送意图、登记与观测的身份保持一致，日志顺序严格递增。候选及阶段重算由定位处理器负责。

## 重放与恢复

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)复用业务状态核对。每条有效预留恢复运动前基值，成功记录采用相同结算规则。哈希有效但业务值失配的记录仍被拒绝，查询保留此前有效前缀。

业务状态的 fork 同时深复制实体、结算索引和事实，包含定位基值。只有成功事实而没有结算时，预留继续保留。正常恢复将原任务设为 interrupted，并保留未决操作。旧定位结算不能推进恢复后的任务。

## 验证入口

[定位提交测试](<../../tests/persistence/position-effect-commit.test.ts>)通过真实写入器保存内存日志，覆盖 MXY/MZ 预留、成功结算及完整重放。同步前旧实体可见，同步失败保留预留。基值、单元、父进度和液路篡改均拒绝。

清洗用例覆盖抬针、废液位平移及下针。清洗子阶段和依赖篡改时，日志与查询保持原值。正常恢复保留清洗未决影响，旧结算不能继续推进。[添加来源测试](<../../tests/application/add-source-position-executor.test.ts>)覆盖首次来源定位、查询及重放。

事实测试覆盖缺少登记、错误预留、资源、快照及通信身份。意图早于预留、登记早于意图、观测早于登记分别拒绝。UNKNOWN 使用私存事实判定，调用方声称的成功无效。交接后基值仍可重算，正常恢复继续锁定原任务。

独立清洗接入的第 1 轮通过定位提交 38 项、独立清洗决策 16 项和原清洗预留 8 项，共 3 个文件、62 项测试。定位提交包含 10 项独立清洗测试，覆盖 3 个阶段及故障恢复。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、129 条复杂度警告。

[加水定位执行器](<water-position-executor.md>)已接入单元派发及成功结算。[新鲜查询](<water-position-query.md>)已接入加水平台、Z 查询及两实体依赖刷新，完整编排见[运行会话](<runtime-water-service.md>)。[清洗执行器](<clean-position-executor.md>)及[添加来源执行器](<add-source-position.md>)已接入各自的查询、零位移及发送流程。
