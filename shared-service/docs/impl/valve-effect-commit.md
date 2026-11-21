# 阀两实体日志提交

加水取排液阀和[清洗取液阀](<clean-valve-commit.md>)已接入模拟写入器与重放，遵守[阀提交规格](<../spec/state-projection-commits.md>)。提交同时更新任务和设备，库存及预算保持原值。[加水阀执行器](<water-valve-executor.md>)负责预留、命令派发及事实结算。[清洗阀执行器](<clean-valve-executor.md>)已接入前置清洗取液阀，服务准入见[单加水受理](<service-water.md>)。

## 契约与私存重算

[阀草稿装配](<../../src/application/tasks/valve-effect-draft.ts>)组合候选、提交 UUID、关联和时间。公开[业务契约](<../../../contracts/src/simulation-commit.ts>)保存独立 valve 操作，变更固定为任务、设备两个已有实体。预留无事实输入，结算恰好引用一个原终态。

[静态分支校验器](<../../src/infrastructure/persistence/effect-operation-validation.ts>)按业务操作分别编译及预热 Schema。[草稿校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)及[记录 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)复用该分派。

[阀匹配器](<../../src/infrastructure/persistence/business-valve-matching.ts>)从私存实体复核任务与动作身份。预留、结算由具体阶段处理器和静态完整表负责。新预留要求全部任务均无在途单元。[静态阀工厂](<../../src/application/tasks/valve-reservation.ts>)从当前状态构造加水、清洗、[添加来源取液阀](<add-intake-valve.md>)或[目标排液阀](<add-dispense-valve.md>)的专用预留。添加按父阶段选择构造器，clean 选择[独立清洗首次取液阀](<standalone-clean-intake-valve.md>)构造器，匹配器再核对完整替换值。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在准备时捕获阀切换前的任务、设备和液路。同步成功后，实体与阀基值索引一起发布。查询在同步前继续读取旧值。

## 原终态与成功发布

结算读取原预留及私存基值，通过工厂重建专用阀预留对象。[单成员事实关联](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)核对原预留提交、命令、成员影响、资源和固定快照哈希。

预留、意图、登记及观测的日志顺序严格递增。任务、动作、单元、操作、服务实例、通信代次和 Pico 编号须一致。结算草稿及原预留携带的可选原生关联均与原事实核对。

匹配器只从私存读取原观测，再调用阀成功候选重算。当前任务和设备须仍等于原预留，全部替换值、输入事件及阶段键须相同。输出、版本和稳定时长由阀候选核对。

成功后输出采用原终态依据。加水取液进入 aspirate/pump，排液进入 dispense/pump。添加清洗取液进入 clean_progress 的 aspirate 阶段，独立清洗直接推进父进度至 Aspirate。针筒内容、来源、预算及库存保持原值。原有效跳过依据随液路版本更新，已有失效依据保持失效。

## 重放与恢复

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)通过相同业务准备路径重建阀基值及结算索引。合法哈希不能替代事实核对，失配记录会停止在此前有效前缀。

状态交接深复制阀基值、实体和回执。副本发布后，原查询仍保留原值。只有成功事实而没有结算记录时，原预留继续保留。正式恢复中断任务并保留在途和未决影响，旧结算不能推进恢复后的实体。

## 验证入口

[阀提交测试](<../../tests/persistence/valve-effect-commit.test.ts>)通过真实写入器核对完整事实链和两实体原子发布。测试验证同步失败与篡改拒绝。日志同时用于完整重放和恢复交接验证。

可选原生关联回归分别验证正确原预留编号可结算、错误编号由写入器及重放拒绝。拒绝后日志、任务和设备保持原值。

20 项加水阀提交测试通过，并随[取液阀验证](<water-intake-valve.md#验证入口>)继续回归。清洗和加水共用私存重算与事实匹配。清洗的连续路径、基值交接及故障恢复结果见[清洗阀验证](<clean-valve-commit.md#验证入口>)。
