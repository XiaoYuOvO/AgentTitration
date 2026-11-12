# 前置清洗定位后的新鲜查询

## 范围与前提

[清洗定位](<clean-position.md>)成功后，新鲜查询为下一定位单元补齐资源版本。lift 和 lower 缺少 Z 版本时查询 STATE Z；waste 缺少平台版本时查询 STATE PLATFORM。inspect 先通过[纯进度提交](<clean-position-advance.md>)进入 lift。

查询接入候选准备、私存匹配及重放。[清洗发送执行器](<clean-position-executor.md>)负责查询派发，正式服务准入沿用[单加水受理](<service-water.md>)。

清洗查询复用 CleanPositionContext 的固定任务、父子身份及首次循环门禁。任务须运行且无在途、暂停或取消意图。针筒内容须已知且精确为空，父依赖须完整匹配当前设备。设备同步、许可和空闲状态须有效，未决影响须为空。

## 共同查询上下文

[共同查询上下文](<../../src/application/tasks/position-query-support.ts>)保存受控输入和父进度，复用 PLATFORM 与 Z 的具体选择器。共同逻辑负责事实校验、设备投影和草稿装配。各动作上下文负责阶段准入及投影后的依赖计算。

WaterPositionQueryContext 保留原入口及行为，依赖仍采用 positionDependencyVersions。CleanPositionQueryContext 采用完整 intakeDependencyVersions，保留针筒、阀及液路版本。上下文与最终候选均深复制冻结。

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)提供 createPositionQueryContext。water、add 和[独立清洗 clean](<standalone-clean-position-executor.md#新鲜查询>)分别选择具体上下文，其余动作拒绝。[共同查询执行核心](<../../src/application/tasks/position-query-executor.ts>)通过该入口重算查询。

## 草稿与因果顺序

刷新复用 task_position_refreshed 的闭合草稿和记录 Schema。任务、设备按原顺序替换。任务只刷新完整依赖、版本、进度序号及更新时间。父子阶段、节点、循环和业务量保持原值。

设备仍采用[设备状态投影](<device-state-commit.md>)，库存、预算和液路保持原值。PLATFORM 使用已刷盘原终态，Z 使用派生资源观测并关联同身份原终态。

[查询私存匹配](<../../src/infrastructure/persistence/business-position-query-matching.ts>)按当前计划选择查询上下文。最近定位提交锚点、意图、登记、原终态及观测的身份和因果顺序沿用[加水查询契约](<water-position-query.md>)。

清洗检查、零位移及定位成功结算均可建立查询锚点。当前任务与设备须仍等于锚点发布快照。旧锚点、缺少登记、Z 终态失配及篡改替换均拒绝。同步成功后才同时发布两实体，重放采用同一匹配路径。

## 验证

先验证共同上下文保留加水查询及零位移后的查询行为，再验证清洗 PLATFORM 和 Z 的两实体刷新。测试覆盖阶段及完整依赖保持，并验证错误锚点和篡改拒绝。同步前后可见性、完整重放及交接后的锚点可用性分别验证。

运行类型检查、构建、Schema 生成和 lint。关键测试按文件运行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每项功能最多 3 轮关键验证，方案和代码分别提交。
