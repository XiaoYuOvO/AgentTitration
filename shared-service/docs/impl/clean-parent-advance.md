# 清洗完成后推进父添加

[清洗定位上下文](<../../src/application/actions/clean-position.ts>)已接入 DoneHandler，遵守[父添加推进规格](<../spec/clean-parent-advance.md>)。默认单循环清洗发布 done 后，原 CleanPositionExecutor.advance 只提交任务，将父进度交接到 Source。[首次来源准备](<add-intake-preparation.md>)继续捕获药品来源并生成取液批次候选。

## 完成前提与下一进度

DoneHandler 是静态阶段表中的具体类。原 PreCleanContext 继续核对运行任务、固定添加身份和清洗子节点。处理器复核默认单循环、空期限及固定来源捕获依据。

当前针筒须已知为空，两泵及 Z 的位置和停止依据须已知。两泵和 Z 均须停止，Z 须位于 0。未知依据返回锁定暂停，非安全高度或已知未停止返回普通暂停。

处理器通过 parallelPumpDependencyVersions 比较父依赖，保留 WATER 版本及原来源和库存版本。成功候选将父 stage 改为 Source，清空 clean_progress，transfer_progress 继续为空。父 node_index 只增加 1，预算和添加确认量保持原值。

## 原提交与故障

[清洗纯进度入口](<../../src/application/tasks/clean-position-advance.ts>)复用原 position_advance 草稿。草稿只替换任务，设备版本放入 expected_device_version。原[私存匹配器](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)从当前实体重算完整候选，沿用设备版本和在途检查。

[定位执行器](<../../src/application/tasks/position-executor.ts>)复用原授权、通信代次和忙碌门禁。推进请求绑定旧清洗子节点，交接后该清洗请求失效。该路径不调用设备 submit。

同步成功前保持 done 任务可见，成功后发布 Source。相同提交重试返回原回执。同步失败保留旧任务及设备，并阻塞后续调用。完整重放恢复交接结果，正式恢复将原运行任务中断并拒绝旧候选。

## 验证入口

[父进度交接测试](<../../tests/application/clean-parent-advance.test.ts>)使用[已完成清洗夹具](<../../tests/fixtures/clean-done.ts>)。纯候选承接双泵和末次抬针完整成功，分别核对共用及独立来源。测试拒绝未完成抬针、非安全高度和旧依赖，并核对未知停止的锁定结果。

独立模拟 Pico Worker 完成整个默认清洗流程后，通过原 advance 交接到 Source。测试核对同步门控、零新增发送及完整重放。私存分别拒绝目标阶段、来源依据和预算篡改。同步失败保留旧状态，正式恢复后拒绝旧交接候选。

第 3 轮通过 4 个文件、35 项测试，其中父进度交接新增 8 项。回归覆盖末次抬针、原清洗纯进度持久化及定位执行器。类型检查、构建及 109 份 Schema 生成通过，lint 为 0 条错误、97 条复杂度警告。
