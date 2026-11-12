# 添加首次网格来源定位

[来源上下文](<../../src/application/actions/add-source-position.ts>)与原定位核心按[来源定位规格](<../spec/add-source-position.md>)组织网格来源定位。准备后的添加从 Source/lift 依次进入 move、lower 和 valve。父阶段保持 Source，随后由[添加取液阀](<add-intake-valve.md>)推进至 Aspirate/pump。[来源取液泵](<add-intake-pump.md>)成功后进入安全抬针阶段。[连续取液驱动](<add-intake-driver.md>)已串联来源定位至抬针。

## 来源与当前前提

[共用来源上下文](<../../src/application/actions/add-source-context.ts>)复制并冻结当前任务和设备。上下文复核当前批次、固定动作身份和唯一累计预算。来源按固定网格坐标唯一解析，传输来源、批次和标定与固定快照匹配。AddSourcePositionContext 浅继承共用上下文，并限定原三个定位阶段。

上下文复核空针筒、针筒状态及完整取液依赖。原捕获的药品库存版本随定位保留。定位采用固定动作 depth_z，并复用原来源坐标解析。

preconditionFailure 同时服务定位和查询。定位核心处理三轴运动前提，查询核心补齐缺少的版本。两条路径使用相同针筒和业务门禁。

## 预留及成功结算

[来源定位预留](<../../src/application/tasks/add-source-position-transition.ts>)复用原两实体构造函数。DeviceUnit 保存完整下一父进度，父和传输子进度保存同一在途身份。参与轴按原规则退为 operation_unknown 候选。

成功结算核对原预留、派发绑定及已保存终态。原投影从运动前基值计算位置，再刷新完整取液依赖。来源库存捕获、选量及确认量保持原值。预算、库存和液路保持原值。

[零位移推进](<../../src/application/tasks/add-source-position-advance.ts>)只接受已确认停止的 advance 决策。该入口使用原 PositionAdvance 草稿，并建立后续查询锚点。

## 查询和发送

[来源查询上下文](<../../src/application/tasks/add-source-position-query.ts>)复用原 PLATFORM 与 Z 选择器。move 补齐平台版本，lift 和 lower 补齐 Z 版本。查询只刷新两实体及完整依赖，阶段和批次量保持原值。

[静态定位工厂](<../../src/application/tasks/position-reservation.ts>)先按动作分派。添加再按 AddStage 分派，PreClean 使用原清洗工厂，Source 使用来源工厂。原私存预留、结算、纯进度、查询和重放均调用同一工厂。

[来源定位执行器](<../../src/application/tasks/add-source-position-executor.ts>)和[来源查询执行器](<../../src/application/tasks/add-source-position-query-executor.ts>)复用原执行核心。来源范围核对任务版本、动作身份及传输节点。原清洗执行器保留 PreClean 范围。

## 验证入口

[定位候选测试](<../../tests/application/add-source-position.test.ts>)覆盖三个阶段、固定来源与深度、零位移及停止依据。非空或未知针筒、旧依赖、错误来源及预算阻止推进。UNKNOWN 事实及错误回执保留原预留。

[来源发送测试](<../../tests/application/add-source-position-executor.test.ts>)复用[独立模拟夹具](<../../tests/fixtures/add-source-position-runtime.ts>)。清洗及准备完成后，安全高度零位移推进建立锚点。平台查询、来源平移、Z 查询及来源下针随后串联，并完整重放。

故障测试覆盖预留同步前零发送、同步失败及 UNKNOWN 终态阻塞。私存与合法哈希重放拒绝伪造来源依赖。查询使用当前任务版本验证旧锚点拒绝，并从真实刷新候选验证篡改拒绝。正式恢复中断来源任务，旧定位预留不能继续推进。

共用来源上下文提取通过原定位的 2 个文件、17 项兼容测试，类型检查、构建和 lint 通过。定位关键验证通过 5 个文件、47 项测试，其中来源定位新增 17 项。回归覆盖原清洗、加水定位及添加准备提交。类型检查、构建及 111 份 Schema 生成通过。lint 为 0 条错误、100 条复杂度警告。
