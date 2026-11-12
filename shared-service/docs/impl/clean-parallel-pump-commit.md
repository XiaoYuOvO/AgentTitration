# 清洗双泵三实体持久化

[双泵私存匹配器](<../../src/infrastructure/persistence/business-clean-parallel-matching.ts>)按[提交规格](<../spec/clean-parallel-pump-commit.md>)重算原预留与完整成功。提交同时发布任务、设备及 WATER 库存，成功后进入抬针。[双泵发送](<clean-parallel-pump-executor.md>)已接入三个原观测及原三实体结算。

## 草稿与校验

[草稿装配](<../../src/application/tasks/clean-parallel-effect-draft.ts>)保存原候选、提交身份、关联和结算时间。clean_parallel_pump 是独立业务操作，固定三实体和两个成员结算键。预留无输入事件，完整成功固定引用两个成员及组终态三个事件。

[公共契约](<../../../contracts/src/simulation-commit.ts>)定义闭合草稿和日志记录，事件与结算键分别要求互异。[业务校验器](<../../src/infrastructure/persistence/business-commit-validation.ts>)及[日志 Codec](<../../src/infrastructure/persistence/simulation-journal-codec.ts>)按完整静态表装配同一操作分支。原单 UV 匹配器排除双泵索引变体。

## 私存原基值与事实

预留从当前私存任务、设备和全部库存调用[静态双泵工厂](<../../src/application/tasks/clean-parallel-reservation.ts>)。完整 ActionType 表选择原 Add 或[独立 Clean](<standalone-clean-parallel-pump.md>)；Add 沿用完整 AddStage 表选择前置、后置或未支持类，重建专用候选。任何任务已有在途单元时，新预留拒绝。[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)捕获预留前任务、设备及库存集合，支持两个固定来源独立。

同步成功后，三实体及两个预留键一起发布。两个键保存同一提交、回执和 parallel_before 基值，结算分别检查键身份及原所属任务。

[共用事实关联](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)接受设备或并行单元，逐一核对三个原观测。每份观测关联原预留后的意图和登记，核对完整命令、成员影响、资源列表及快照哈希。

匹配器要求三个绑定完全相同，再通过同一静态工厂从原基值恢复 CleanParallelReservation 或独立单层进度的 StandaloneCleanParallelReservation。原候选复核完整成功及组内成员同值，私存比较全部实体替换、输入事件及两个结算键。

## 发布、重放与恢复

同步前，查询继续读取此前发布值。同步成功后，完整成功一次发布三实体；同步失败保留原预留或此前状态。同内容重试返回原回执，重复成员结算键拒绝。

重放使用同一业务匹配器重建原基值和结算。合法哈希无法替代业务核对，失配记录拒绝后保留有效前缀。状态交接深复制基值、实体和事实，副本发布保持源状态独立。

正式恢复保留原双泵在途及 WATER 占用，并中断任务。两泵及针筒内容保持未知，WATER 库存登记未决操作。独立清洗来源库存保持原值，恢复后的实体拒绝旧成功草稿。

## 验证入口

[持久化夹具](<../../tests/fixtures/clean-parallel-store.ts>)依次提交取液阀、取液泵、原期限等待和排液阀。夹具从私存当前值生成双泵预留和三个原观测。

[持久化测试](<../../tests/persistence/clean-parallel-pump-commit.test.ts>)核对共用与独立来源、精确分数库存及其他占用。主路径还核对两泵位置、计数、资源版本和成员依据，完整重放后实体保持同值。

篡改测试覆盖预留库存、成功库存及抬针阶段。事实测试覆盖缺少登记或成员观测。两个阶段均验证同步可见性和同步失败。交接测试核对独立来源基值；恢复测试核对 WATER 未决影响、独立清洗库存及旧成功草稿拒绝。

前置双泵持久化共 14 项测试。[后置双泵验证](<post-clean-parallel-pump.md#验证入口>)同时回归原三实体提交、完整重放及恢复，并核对后置独立参数和库存占用。
