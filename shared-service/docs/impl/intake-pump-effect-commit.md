# 针筒取液三实体日志提交

[取液草稿装配](<../../src/application/tasks/intake-pump-effect-draft.ts>)将[加水取液候选](<water-intake-pump.md>)和[清洗取液候选](<clean-intake-pump.md>)接入日志队列，遵守[三实体提交规格](<../spec/intake-pump-effect-commit.md>)。刷盘成功后一起发布任务、设备和来源库存。[加水取液执行器](<water-intake-pump-executor.md>)负责预留、派发和原终态结算。

## 契约及校验

[公共提交契约](<../../../contracts/src/simulation-commit.ts>)定义独立 intake_pump 操作。changes 固定为任务、设备和库存，action_result 为 null。预留无事实输入，结算引用一个原终态。取液与排液分别使用具体闭合变体。

[操作分支校验器](<../../src/infrastructure/persistence/effect-operation-validation.ts>)增加取液具体类及静态表项。[草稿校验](<../../src/infrastructure/persistence/business-commit-validation.ts>)和[记录 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)采用同一分派。生成入口输出独立取液草稿和记录 Schema。

## 私存与发布

[取液匹配器](<../../src/infrastructure/persistence/business-intake-pump-matching.ts>)核对私存三实体和当前动作。[静态工厂](<../../src/application/tasks/intake-pump-reservation.ts>)按固定动作创建专用预留对象。添加再按完整父阶段表分派：

- PreClean 使用清洗取液类。
- Aspirate 使用[添加来源取液类](<add-intake-pump.md>)。
- PostClean 使用[后置清洗取液入口](<post-clean-intake-pump.md>)。

新预留要求全部任务无在途单元，并使用全部私存库存重建候选。库存版本、来源和预算由各受控上下文复核。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在 prepare 捕获取液前的任务、设备和库存。原始基值来自私存，调用方只提交候选。同步成功后，三实体、原预留和基值索引一起发布。

结算从原三实体基值重建不透明预留，核对当前三实体及原事实链。意图引用原预留，命令、资源、成员和快照须匹配。原预留和本次草稿中的可选原生关联均与事实核对。

成功结算扣减库存并释放本次占用，确认针筒内容。加水进入 aspirate/done，添加进入 aspirate/lift_after。[清洗进入 settle 并保存原截止时间](<clean-intake-pump-commit.md>)。目标预算与累计已送量保持原值，依赖更新到结算后的库存版本。合法哈希不能替代私存重算。

## 重放与恢复

[日志重放](<../../src/infrastructure/persistence/simulation-journal-replay.ts>)复用业务准备与发布，重建原基值和去重索引。状态交接深复制三实体、基值、事实和回执，副本发布保持原查询独立。

[恢复上下文](<../../src/application/recovery/recovery-context.ts>)按 aspirate 成员识别未决库存影响。正式恢复中断任务，保留库存 reserved 和未决操作，原剩余量退为待核对候选。旧结算无法推进恢复后的实体。

## 验证入口

[取液提交测试](<../../tests/persistence/intake-pump-effect-commit.test.ts>)覆盖完整事实链、精确库存结算、三实体延迟发布及两阶段同步失败。测试核对闭合契约、去重、完整重放、排队旧候选及恢复交接。

篡改库存、针筒余量或目标预算时，写入器与合法哈希重放均拒绝。缺少登记、错误原预留、事实顺序、快照失配及原生编号错误均拒绝结算。正式恢复保留库存占用，旧结算保持拒绝。

清洗接入验证通过 5 个文件、64 项测试，其中加水取液提交 16 项、[清洗取液提交](<../../tests/persistence/clean-intake-pump-commit.test.ts>)12 项。回归覆盖加水取液执行器、清洗取液纯候选和清洗阀提交。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。[加水取液执行器](<water-intake-pump-executor.md>)和[完整加水驱动](<water-driver.md>)已接入。服务准入见[单加水受理](<service-water.md>)。
