# 清洗取液泵三实体持久化

[取液匹配器](<../../src/infrastructure/persistence/business-intake-pump-matching.ts>)按[清洗取液提交规格](<../spec/clean-intake-pump-commit.md>)重算任务、设备和入口库存。成功后保存清洗量及原等待截止时间。[清洗取液发送链](<clean-intake-pump-executor.md>)已接入，[原期限等待](<clean-wait.md>)已接入，[双泵持久化](<clean-parallel-pump-commit.md>)已接入。

## 工厂及重算

[静态取液工厂](<../../src/application/tasks/intake-pump-reservation.ts>)覆盖全部 ActionType。Add 创建清洗取液预留，Water 创建原加水取液预留。其余动作返回未支持，各专用上下文复核本阶段前提。

[草稿装配](<../../src/application/tasks/intake-pump-effect-draft.ts>)使用共同 SyringeIntakeTransition，沿用原取液日志契约。

预留从当前私存实体及全部库存重建专用候选。清洗取液首次捕获 syringe_clean 来源和库存版本，前序空来源依赖符合[候选规则](<../spec/clean-intake-pump.md>)。

结算从私存保存的原三实体基值恢复预留，并核对[原单成员事实](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)。完整替换值须与重算相同，库存、清洗量及期限的篡改均被拒绝。

## 发布与恢复

同步成功后，三实体及原基值索引一起发布。同步失败保留已发布状态，其他库存保持原值。

清洗成功进入 settle，保存结算 now_ms 加固定等待时长的截止时间。重放从日志读取同一结算时间，保留原期限。同内容重试返回原回执。

[交接与重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)深复制基值和事实，副本发布保持源状态独立。[正式恢复](<../../src/application/recovery/recovery-context.ts>)保留入口占用及未决操作，并中断任务。恢复后的实体拒绝旧成功候选。

## 验证

[持久化测试](<../../tests/persistence/clean-intake-pump-commit.test.ts>)先实际提交清洗阀的预留、事实和结算，再串联取液提交。共 12 项测试覆盖：

- 精确分数库存、固定清洗量及目标预算保持原值。
- 原截止时间、完整依赖、重放及同内容重试。
- 库存、内容及期限篡改拒绝，合法哈希的期限篡改拒绝重放。
- 缺少登记，以及两阶段同步可见性和同步失败。
- 三实体基值独立交接、正式恢复及旧结算拒绝。

第 2 轮通过 5 个文件、64 项测试。回归覆盖原加水取液提交及执行器、清洗取液纯候选和清洗阀提交。类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
