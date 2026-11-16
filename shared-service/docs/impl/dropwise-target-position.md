# 滴加目标定位

[目标上下文](<../../src/application/actions/dropwise-target-context.ts>)和[定位决策](<../../src/application/actions/dropwise-target-position.ts>)按[目标定位规格](<../spec/dropwise-target-position.md>)承接 Target/lift，依次完成抬针、目标平移和下针，进入 Target/valve。预算预留、份进度、可信针筒内容和来源库存保持原值。

## 份量、预算及内容

受控上下文捕获固定定义和当前任务设备，核对 Running/Target、动作身份、空暂停和在途、Dispense方向、目标管及零确认量。

固定分份通过dropwisePortionMatches校验。本次选量必须为正，且在当前份及全动作剩余量内。唯一预算已用量等于累计已送量，预留等于本次选量，其余预算预留为0。固定来源、批次及标定匹配；来源依赖为空或唯一捕获，允许首次直接复用可信内容。

运行前提核对完整intake依赖、针筒停止、参考、能力和版本。内容同来源同批、不超过容量，且至少覆盖本次选量的精确名义体积。内容大于本次选量时继续定位，后续份量和分数余液保持。

## 定位和查询

[定位预留与零推进](<../../src/application/tasks/dropwise-target-position-transition.ts>)复用原PositionUnit、两实体更新和单任务position_advance。成功按Lift、Move、Lower、Valve推进，父保持Target，刷新完整intake依赖。参与轴在预留期间退为未知，完整原终态结算后清空两级在途。

[查询上下文](<../../src/application/tasks/dropwise-target-position-query.ts>)通过完整定位阶段子集表选择Z或平台查询，复核同一内容与预算前提，只更新设备和依赖。

[锚点索引](<../../src/infrastructure/persistence/business-position-anchor.ts>)接受已发布PrepareTarget，使直接复用内容且Z非零、缺版本时可从目标准备锚点先查询再抬针。原PrepareIntake、运动、零推进和刷新锚点保持。

[定位及查询执行器](<../../src/application/tasks/dropwise-target-position-executor.ts>)复用原核心，独立范围限定Target、当前任务版本和目标传输子节点。完整DropwiseStage定位工厂为Target装配专用类，Source和Aspirate保持原入口。

## 持久化与故障

私存、预留、结算、零推进、查询及重放经同一工厂重算。预留刷盘后才发送；UNKNOWN或同步失败保留此前发布状态、原预算和可信内容，并阻塞继续发送。

正式恢复中断任务，保留目标预算及份进度，原定位预留不能推进恢复后的实体。

## 验证入口

[纯候选测试](<../../tests/application/dropwise-target-position.test.ts>)覆盖三个阶段、空或唯一来源捕获、大于本次选量的可信分数内容、零推进与MZ0、第四份非零进度、份量/预算/来源失配、未知内容和旧依赖及捕获隔离。

[实际发送测试](<../../tests/application/dropwise-target-position-executor.test.ts>)从真实检查及目标准备，或独立模拟Pico完整来源补取抬针后进入定位。验证查询、目标深度、内容预算与库存原值、完整重放，以及非零Z缺版本时的准备锚点查询。

主要故障覆盖同步前零发送、旧版本/父节点/来源与添加范围、两阶段同步失败、私存及合法哈希重放拒绝份量与依赖篡改、UNKNOWN及恢复后拒绝旧预留。

当前验证覆盖5个文件、44项：目标定位候选8项、执行与重放9项、滴加来源定位9项、目标准备提交9项、原添加目标定位9项，均通过。首轮类型检查发现测试环境联合类型不含统一request入口，改为显式构造请求；第二轮有1项错误锚点测试预期与原查询核心不符，独立实例改为断言Blocked/RefreshNotDurable后，第三轮类型检查和9项执行测试通过。其余已通过测试未重复运行。

类型检查、构建、141份契约生成通过；lint为0错误、148条警告，新增目标上下文3条复杂度警告。错误锚点负例不影响正常查询实例，成功链核对STATE Z、MZ、STATE PLATFORM、MXY、必要Z查询及下针顺序。

[目标排液阀](<dropwise-dispense-valve.md>)承接Target/valve，成功后进入Dispense/pump。[目标排液驱动](<dropwise-dispense-driver.md>)串联实际排液及抬针，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
