# 加水排液泵两实体日志提交

泵预留和成功结算已接入模拟写入器与重放，遵守[泵提交规格](<../spec/pump-effect-commit.md>)。预算和针筒余量在同一次刷盘后发布，库存保持原值。[泵执行器](<water-pump-executor.md>)负责预留、派发和原终态结算。服务准入保持全等待和单 UV。

## 契约与私存基值

[泵草稿装配](<../../src/application/tasks/pump-effect-draft.ts>)组合原候选、提交身份、关联和时间。[业务契约](<../../../contracts/src/simulation-commit.ts>)增加独立 pump 分支，固定任务与设备两实体。预留无输入事实，结算恰好引用一个原终态。

[操作校验器](<../../src/infrastructure/persistence/effect-operation-validation.ts>)通过静态完整表装配泵 Schema。业务草稿和日志记录均按同一操作分派校验。[生成入口](<../../../scripts/generate.mjs>)单独输出泵草稿与记录 Schema。

[泵匹配器](<../../src/infrastructure/persistence/business-pump-matching.ts>)按 reserve、settle 阶段使用具体处理器。预留从当前私存实体重建[WaterPumpReservation](<../../src/application/tasks/water-pump-transition.ts>)，核对完整替换值和阶段键。其他任务已有在途单元时，写入器拒绝新预留。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在准备时捕获排液前任务和设备。同步成功后，实体、原预留及 pump_before 索引一起发布。基值包含已知内容和预算，调用方不能替代。

## 原终态与成功发布

结算从私存索引恢复原预留，并调用[单成员事实校验](<../../src/infrastructure/persistence/single-member-effect-facts.ts>)。预留、意图、登记及观测的序号严格递增。命令、成员影响、SYRINGE 资源和快照哈希均与原单元相同。

事实须绑定原任务、动作、单元、操作、实例、通信代次和 Pico 编号。原预留与结算草稿中已提供的原生关联也参与核对。调用方构造的成功候选不能替代私存原观测。

匹配器从原基值重算完整成功结算。OK、F、带符号脉冲和版本推进由原泵候选核对。预算预留转入已用，已送量累计，余量按精确比例扣减。任务进入 lift_after，父动作保持未完成。

任务与设备同步后一起发布。未知事实、失配候选和同步失败保留此前状态。只有事实而没有成功结算时，针筒内容和位置继续保留未知候选。

## 重放与恢复

[重放器](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)按记录重建基值及阶段索引，复用相同业务准备规则。记录哈希合法时，余量或预算篡改仍会拒绝。重放停在此前有效边界。

状态交接深复制基值、实体、事实和回执。交接副本可以重算结算，原查询状态保持独立。同内容重试返回原回执，提交或阶段身份冲突沿用共用门禁。

正式恢复中断旧任务并保留在途、预算占用和未决影响。恢复后的两实体与原预留不再相同，旧结算不能推进任务。旧 UV、定位和阀索引分别保留自己的分支。

## 验证入口

[泵提交测试](<../../tests/persistence/pump-effect-commit.test.ts>)通过真实写入器保存内存日志。整批和后续批次分别核对累计量、预算及余量。测试还覆盖原子发布、事实失配、同步失败、排队旧候选及合法哈希的篡改拒绝。

原预留编号分别验证匹配成功和错误拒绝。完整重放及基值交接保留去重身份，正式恢复后旧结算拒绝，日志和实体保持恢复后的值。

[阶段夹具](<../../tests/fixtures/water-position-store.ts>)在受理记录中将已用和预留脉冲归零，再在运行阶段起点保存累计量。后续批次测试验证受理初值与运行进度分别符合契约。

第二轮关键验证共 7 个文件、113 项测试通过，包含 23 项泵提交测试。回归覆盖泵候选和既有阀、定位路径，并包含真实文件单 UV。类型检查、构建及 93 份 Schema 生成通过。lint 为 0 条错误、73 条复杂度警告。独立只读审查未发现必改缺陷或主要测试缺口。
