# 加水排液阀两实体日志提交

阀预留和成功结算已接入模拟写入器与重放，遵守[阀提交规格](<../spec/valve-effect-commit.md>)。提交同时更新任务和设备，库存及预算保持原值。[阀执行器](<water-valve-executor.md>)负责预留、命令派发及事实结算。服务准入仍为全等待和单 UV。

## 契约与私存重算

[阀草稿装配](<../../src/application/tasks/valve-effect-draft.ts>)组合候选、提交 UUID、关联和时间。公开[业务契约](<../../../contracts/src/simulation-commit.ts>)保存独立 valve 操作，变更固定为任务、设备两个已有实体。预留无事实输入，结算恰好引用一个原终态。

[静态分支校验器](<../../src/infrastructure/persistence/effect-operation-validation.ts>)分别编译及预热 UV、定位、零位移和阀 Schema。[草稿校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)及[记录 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)复用该分派。

[阀匹配器](<../../src/infrastructure/persistence/business-valve-matching.ts>)从私存实体复核任务与动作身份。预留、结算由具体阶段处理器和静态完整表负责。新预留要求全部任务均无在途单元，并从当前状态重算完整替换值。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在准备时捕获阀切换前的任务、设备和液路。同步成功后，实体与阀基值索引一起发布。查询在同步前继续读取旧值。

## 原终态与成功发布

结算读取原预留及私存基值，重建[阀预留对象](<../../src/application/tasks/water-valve-transition.ts>)。[单成员事实关联](<../../src/infrastructure/persistence/single-member-effect-facts.ts>)核对原预留提交、命令、成员影响、资源和固定快照哈希。

预留、意图、登记及观测的日志顺序严格递增。任务、动作、单元、操作、服务实例、通信代次和 Pico 编号须一致。结算草稿及原预留携带的可选原生关联均与原事实核对。

匹配器只从私存读取原观测，再调用阀成功候选重算。当前任务和设备须仍等于原预留，全部替换值、输入事件及阶段键须相同。输出、版本和稳定时长由阀候选核对。

成功后输出采用原终态依据，任务进入排液泵阶段。针筒内容、来源、预算及库存保持原值。原有效跳过依据随液路版本更新，已有失效依据保持失效。

## 重放与恢复

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)通过相同业务准备路径重建阀基值及结算索引。合法哈希不能替代事实核对，失配记录会停止在此前有效前缀。

状态交接深复制阀基值、实体和回执。副本发布后，原查询仍保留原值。只有成功事实而没有结算记录时，原预留继续保留。正式恢复中断任务并保留在途和未决影响，旧结算不能推进恢复后的实体。

## 验证入口

[阀提交测试](<../../tests/persistence/valve-effect-commit.test.ts>)通过真实写入器保存内存日志，覆盖完整事实链、两实体原子发布、篡改拒绝、同步失败、完整重放、去重和恢复交接。

可选原生关联回归分别验证正确原预留编号可结算、错误编号由写入器及重放拒绝。拒绝后日志、任务和设备保持原值。

关键验证共 6 个文件、82 项测试通过，包含 20 项阀提交测试。事实校验重构已通过定位 18 项及单 UV 2 项回归。类型检查、构建及 91 份 Schema 生成通过。lint 为 0 条错误、68 条复杂度警告。原预留关联修复及回归已通过独立只读复核。
