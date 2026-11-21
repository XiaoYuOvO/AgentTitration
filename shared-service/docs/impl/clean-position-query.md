# 清洗定位新鲜查询

[清洗查询上下文](<../../src/application/tasks/clean-position-query.ts>)已接入定位后的两实体刷新，遵守[清洗查询规格](<../spec/liquid-path-and-cleaning.md>)。查询派发已接入[清洗发送链](<clean-position-executor.md>)。

## 上下文与投影

CleanPositionQueryContext 复用 CleanPositionContext，绑定前置清洗的父子身份及首次循环。入口检查精确空针筒、完整父依赖及设备就绪状态。具体资源选择器按静态表处理 lift、waste 和 lower。

[共同上下文](<../../src/application/tasks/position-query-support.ts>)提供资源观测与原终态的载荷匹配，并复用设备状态投影。清洗子类从投影后的设备计算 intakeDependencyVersions，保留针筒、阀和液路依赖。

共同装配只替换父进度的 dependency_versions，父子节点、阶段及循环保持原值。任务版本、progress_seq 及时间沿用共同更新函数，最终草稿深复制冻结。

## 私存与重放

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)提供 createPositionQueryContext，加水、添加来源及目标、前后置清洗和[独立清洗](<standalone-clean-position-executor.md>)使用各自具体类。尚未实现的动作和阶段继续拒绝查询。

[私存查询匹配](<../../src/infrastructure/persistence/business-position-query-matching.ts>)从当前私存实体选择上下文。最近定位提交、意图、登记及观测的匹配沿用原规则，完整替换值由上下文重算。

同步成功后，写入器同时发布任务、设备及新锚点。同步失败保留旧实体。重放及状态交接保留查询依据，副本发布保持原状态独立。

## 验证入口

[清洗查询测试](<../../tests/persistence/clean-position-query.test.ts>)的 11 项在第 3 轮通过，覆盖以下主路径：

- 检查或零位移建立锚点，3 个定位阶段刷新完整依赖并完整重放。
- MZ 预留及成功结算后刷新 PLATFORM；MXY 成功结算后刷新 Z。
- 错误锚点、完整依赖篡改及缺少 Z 原终态均拒绝。
- 非空针筒、未知内容和失效液路依赖拒绝查询。
- 同步前保留旧两实体，同步成功后同时发布，同步失败保留原值。
- 重放交接后仍可重算查询，副本发布保持原状态独立。

[加水查询测试](<../../tests/application/water-position-query.test.ts>)的 10 项及[清洗纯进度测试](<../../tests/persistence/clean-position-advance.test.ts>)的 10 项回归通过，共 3 个文件、31 项测试。共同上下文的 25 项兼容验证见[加水查询说明](<water-position-query.md#验证入口>)。

类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
