# 滴加来源定位

[来源上下文](<../../src/application/actions/dropwise-source-context.ts>)与[定位候选](<../../src/application/actions/dropwise-source-position.ts>)按[来源定位规格](<../spec/dropwise-source-position.md>)复用抬针、平移和下针核心，将 Source/lift 推进到 Source/valve。定位保留补取量、份进度、预算、库存和液路。

## 固定份量与来源

[共用份量核对](<../../src/domain/dropwise-portion.ts>)校验固定总量、portionSteps 当前份量，以及前序份总量加份内已送量的累计等式。来源准备及定位使用同一函数，分别保留原错误语义。

DropwiseSourceContext 核对当前 Running/Source、身份、空暂停及在途、传输方向、零确认量和剩余量上限。固定 active 网格来源、批次、标定及唯一库存依赖必须一致，当前预算已用量等于累计已送量，预留均为 0。

运行前提允许空内容或同来源同批、不足一个完整标定脉冲的精确余液。未知液路、针筒位置或停止及未决影响产生锁定暂停；内容或完整取液依赖失配产生普通暂停。针筒能力、参考与版本另行核对。

## 预留、查询与发送

[预留与纯推进](<../../src/application/tasks/dropwise-source-position-transition.ts>)复用原两实体 PositionUnit 和设备投影：预留保存完整下一进度及两级在途，成功结算要求匹配派发身份和持久化的 OK 完整终态。刷新设备依赖时保留来源库存元数据。

[新鲜查询](<../../src/application/tasks/dropwise-source-position-query.ts>)在 Lift/Lower 缺 Z 版本时查询 Z，在 Move 缺平台版本时查询 PLATFORM。[查询锚点索引](<../../src/infrastructure/persistence/business-position-anchor.ts>)还接受已持久化的滴加来源准备提交，使初始 Z 非零且版本缺失时能先查询再抬针。锚点绑定准备的操作、提交和回执，以及发布后的任务和当前设备；查询仍须满足实体同值、身份及意图、登记、观测顺序约束。刷新保留完整 intake 依赖与份进度。

[来源定位及查询执行器](<../../src/application/tasks/dropwise-source-position-executor.ts>)使用独立滴加来源范围。原静态工厂增加完整 DropwiseStage 表，目前仅 Source 使用该工厂。私存预留、纯推进、查询和重放均经相同入口重算。

发送沿用预留刷盘后的发送意图、登记、观测和结算。同步失败阻止发送；UNKNOWN 终态保留在途及参与轴未知状态并阻塞后续执行。已确认停止的零位移采用任务纯推进。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-source-position.test.ts>)覆盖三阶段、分数余液、零位移停止门禁、份量/预算/来源失配、未知和旧依赖，以及冻结和阶段范围。

[执行测试](<../../tests/application/dropwise-source-position-executor.test.ts>)从真实 Accepted 检查和来源准备开始，使用独立模拟 Pico Worker 覆盖两条入口：Z=0 时零发送抬针推进；Z 非零且版本缺失时，从来源准备锚点先查询 Z 再抬针。随后经平台查询、平移、Z 查询和下针完成至 Valve，核对固定深度、完整来源依赖、分份与库存原值和整链重放，并覆盖同步前零发送、同步失败、旧版本/节点/范围、私存及合法哈希伪造、UNKNOWN 和恢复后的旧候选。

当前验证通过：纯定位候选 7 项、模拟定位执行 9 项、补取准备 10 项、准备持久化 9 项、原添加来源定位 9 项及加水定位 13 项，共 57 项关键测试与回归。类型检查、139 份契约生成及 lint 通过；lint 为 0 错误、141 条警告，其中新增来源状态和前提检查各有 1 条复杂度警告。

[来源取液阀](<dropwise-intake-valve.md>)已接入，成功后进入 Aspirate/pump。[连续取液驱动](<dropwise-intake-driver.md>)串联来源泵和安全抬针，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
