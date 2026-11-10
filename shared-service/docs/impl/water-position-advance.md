# 加水定位零位移推进

[候选准备函数](<../../src/application/tasks/water-position-advance.ts>)将零位移定位决策接入任务提交。当前位置满足目标且参与轴停止已确认时，任务继续下一子阶段。候选遵守[零位移规格](<../spec/water-position-advance.md>)，服务装配见[单加水运行会话](<runtime-water-service.md>)。

## 候选与执行入口

准备函数复用固定任务、父子进度和来源校验。初始空依赖采用规定的空结构，后续依赖须与当前设备匹配。定位决策返回 advance 时，[共同草稿装配](<../../src/application/tasks/position-effect-draft.ts>)构造单任务替换。装配函数验证闭合 Schema，并深复制冻结候选。

排液的 4 个定位阶段分别推进至 move、lower、valve 和 done。[取液安全抬针](<water-intake-lift.md>)在安全高度直接推进至 valve，并保留来源库存依赖。任务存储版本、task_version、progress_seq 及父 node_index 各增加 1。动作阶段、预算和确认脉冲保持原值。

[执行器](<../../src/application/tasks/water-position-executor.ts>)的 advance 与设备执行入口共用活动和阻塞状态。请求绑定任务版本、动作及取排液子节点，并携带操作和提交 UUID。入口复制请求，核对授权及通信代次后提交候选。

成功回执须属于当前存储代次，当前通信代次也须保持有效。准备阶段的旧请求和非零决策返回拒绝。提交失败或代次变化使实例阻塞，status 保留原阻塞代码。

零位移只提交任务，设备、库存及液路保持原值。执行入口不创建执行单元，也不调用设备发送。

## 私存重算与最近定位提交

[公共契约](<../../../contracts/src/simulation-commit.ts>)定义 position_advance 的独立草稿和记录。变更固定为一个任务替换。payload 保存设备身份、设备实体预期版本和决策时间。关联字段排除单元、通信代次及 Pico 编号。

[私存匹配器](<../../src/infrastructure/persistence/business-position-advance-matching.ts>)在出队时复核设备版本，并从当前任务和设备重算完整候选。任何任务已有在途单元时拒绝提交。任务或设备已变化时，排队候选须重新匹配。

[最近定位提交](<../../src/infrastructure/persistence/business-position-anchor.ts>)按任务保存操作和提交 UUID、回执及发布后的任务和设备快照。position 成功结算、零位移推进及新鲜查询刷新均在同步成功后更新索引。

[查询匹配器](<../../src/infrastructure/persistence/business-position-query-matching.ts>)从该索引核对查询依据。查询意图须晚于最近定位提交，当前两实体须仍等于索引快照。新定位提交替代旧依据，外部实体变化和正式恢复也使旧快照失效。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)同时发布任务及索引。重放复用相同匹配路径，状态交接深复制索引与回执。

## 验证入口

[零位移测试](<../../tests/application/water-position-advance.test.ts>)的 15 项测试通过，覆盖以下主路径：

- 4 个定位阶段缺少运动版本时仍可零位移推进，设备派发计数为 0。
- 草稿与记录拒绝单元及原生通信编号，篡改候选和失效依赖均拒绝。
- 同步前保留旧任务，同步失败保留原实体并阻塞后续推进。
- 前序提交改变任务或设备后，排队零位移候选在出队时拒绝。
- 新零位移替代旧依据后，写入器与重放均拒绝旧查询。
- 正式恢复后，旧定位依据及原查询事实不能继续刷新。
- 状态交接保留最近定位提交，副本发布保持原查询状态独立。

[模拟端口夹具](<../../tests/fixtures/water-position-runtime.ts>)支持初始 Z、目标 XY 和缺失运动版本。进程内模拟验证零位移抬针后查询平台、平移、查询 Z 并下针。独立模拟 Pico Worker 验证零位移抬针、零位移平移、Z 查询和下针。两种流程均完整重放任务与设备。

零位移的 15 项测试通过。停止依据修正后的完整验证包含真实 CLI、MCP 加水及 UV 回归，结果见[运行会话验收](<runtime-water-service.md#验证入口>)。

目标管排液已接入[阶段驱动](<water-dispense-driver.md>)。[完整加水驱动](<water-driver.md>)已串联取液切阀与针筒取液，正式运行接入见[单加水装配](<runtime-water-service.md>)。
