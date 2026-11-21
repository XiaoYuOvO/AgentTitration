# 清洗取液泵三实体持久化

[取液匹配器](<../../src/infrastructure/persistence/business-intake-pump-matching.ts>)按[清洗取液提交规格](<../spec/state-projection-commits.md>)重算任务、设备和入口库存。成功后保存清洗量及原等待截止时间。前置清洗已接入[取液发送链](<clean-intake-pump-executor.md>)、[原期限等待](<clean-wait.md>)及[双泵持久化](<clean-parallel-pump-commit.md>)。[后置清洗](<post-clean-intake-pump.md>)已接入首次取液和原期限等待。

## 工厂及重算

[静态取液工厂](<../../src/application/tasks/intake-pump-reservation.ts>)覆盖全部 ActionType。Water 创建原加水取液预留。Add 的 PreClean、PostClean 分别通过 create、createPost 构造清洗预留，Aspirate 构造添加来源取液预留。Clean 使用[独立清洗首次取液](<standalone-clean-intake-pump.md>)的专用预留，维护单层父进度。其余动作和父阶段返回未支持，各专用上下文复核本阶段前提。

[草稿装配](<../../src/application/tasks/intake-pump-effect-draft.ts>)使用共同 SyringeIntakeTransition，沿用原取液日志契约。

预留从当前私存实体及全部库存重建专用候选。清洗取液在此捕获 syringe_clean 来源和库存版本。前置取液前依赖为空来源，后置取液前保留原药品来源。预留及成功后均捕获本次清洗液来源，分别遵守[前置候选](<../spec/liquid-path-and-cleaning.md>)和[后置候选](<../spec/liquid-path-and-cleaning.md>)规则。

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

[后置取液验证](<post-clean-intake-pump.md#验证入口>)同时回归原前置候选、发送、等待和三实体提交。独立配置、完整重放、库存占用及原期限的验证结果由该说明维护。
