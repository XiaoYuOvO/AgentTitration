# 清洗取液机械与库存共用准备

[共用准备函数](<../../src/application/tasks/clean-intake-preparation.ts>)按[提取规格](<../spec/liquid-path-and-cleaning.md>)保存清洗取液的机械、精确计量与库存实现。[原上下文](<../../src/application/tasks/clean-intake-pump-context.ts>)继续负责前、后置添加父进度、阶段及循环身份。

## 实现边界

prepareCleanIntake 接收受控上下文的固定定义、设备、废液位和保存依赖，并读取本次来源库存。原参考、停止、阀路、行程和能力检查，以及精确容量和可用量运算均在同一实现内完成。返回原液路基值、来源和库存，以及冻结的命令、名义量、预留合计及成功后余额。

原 CleanIntakePumpContext 保留 create、createPost、dependencies 和字段读取接口。capture 仍先检查 Aspirate 与空期限，再调用共用准备。后续循环的来源及库存版本检查保持原位置。cleanIntakeVolume 从原模块继续导出，调用方保持原入口。

取液预留、三实体发布、来源切换、截止时间与原期限等待保持原实现。[独立清洗取液泵](<standalone-clean-intake-pump.md>)已通过同一共用准备接入专用父进度及三实体流程，正式服务能力保持当前已装配范围。

## 验证入口

原测试保持原值。验证使用[前置候选](<../../tests/application/clean-intake-pump.test.ts>)、[三实体提交](<../../tests/persistence/clean-intake-pump-commit.test.ts>)、[前置派发](<../../tests/application/clean-intake-pump-executor.test.ts>)、[后置候选与等待](<../../tests/application/post-clean-intake-pump.test.ts>)及[后置派发](<../../tests/application/post-clean-intake-pump-executor.test.ts>)，覆盖精确库存、所属策略、实际派发和原期限保持。

第 1 轮通过全部 58 项：前置候选 8 项、三实体提交 12 项、前置派发 23 项、后置候选与等待 5 项、后置派发 10 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、130 条复杂度警告，与本轮基线相同。独立静态审查未发现确定缺陷或主要覆盖缺口，确认原运算顺序、错误分类、冻结规则和多循环依赖复核保持一致。
