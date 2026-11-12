# 添加首次网格来源取液泵

[取液上下文](<../../src/application/tasks/add-intake-pump-context.ts>)按[取液规格](<../spec/add-intake-pump.md>)承接 Aspirate/pump。完整成功后确认本批取液，并进入 Aspirate/lift_after。[安全抬针](<add-intake-lift.md>)承接本批取液。[连续取液驱动](<add-intake-driver.md>)串联来源定位至抬针，随后由[目标排液驱动](<add-dispense-driver.md>)承接排液。

## 来源与命令

[共用来源上下文](<../../src/application/actions/add-source-context.ts>)通过 createAspirate 捕获首次添加取液。原 create 继续限定 Source，定位及切阀沿用原入口。内部捕获复用固定网格来源、批次、标定及唯一预算校验。

专用上下文复核空针筒、当前来源深度及完整设备依赖。来源库存须已知，版本须匹配前序捕获值。阀输出须等于通用取液配置，设备须同步、空闲且运动许可有效。

本批脉冲沿用准备时的选量。[网格来源取液共用函数](<../../src/application/tasks/source-intake-pump-support.ts>)捕获唯一已知库存，按固定位置和资源方向生成带符号命令，核对行程与运行参数，并复用原有理数增减。添加上下文继续核对空针筒、名义体积、可用库存和容量。共用提取后，类型检查及原添加候选与执行器共 13 项测试通过。

## 三实体预留与成功结算

[来源取液预留](<../../src/application/tasks/add-intake-pump-transition.ts>)复用原针筒运动单元和三实体构造函数。预留增加本次库存占用，将针筒内容及运动状态退为未知候选。父、传输子进度和在途单元保存同一身份。

成功结算从原基值核对派发绑定和完整 PMOVE 终态。库存剩余量扣减本批精确体积，只释放本次占用。针筒确认药品来源及批次，液路建立同来源依据。原 last_completed_action 保持原值。

结算清空在途并刷新设备及库存依赖。父阶段保持 Aspirate，传输进入 LiftAfter。确认脉冲等于本批选量，目标预算和累计已送量保持原值。

## 发送、重放与恢复

[取液工厂](<../../src/application/tasks/intake-pump-reservation.ts>)保留完整动作表。添加再按完整父阶段表分派：PreClean 使用清洗取液类，Aspirate 使用来源取液类。

[添加取液执行器](<../../src/application/tasks/add-intake-pump-executor.ts>)复用原 IntakePumpExecutor。专用范围检查当前任务版本、Aspirate 和传输子节点。来源库存由父依赖取得，随后由取液上下文核对。

[三实体匹配器](<../../src/infrastructure/persistence/business-intake-pump-matching.ts>)从私存重建预留和结算。实时提交及重放共用同一工厂。预留刷盘后发送原命令，登记及终态持久化后才发布成功结算。

UNKNOWN 和同步失败保留原预留及库存占用。正式恢复中断任务，库存剩余量退为待核对候选。旧成功结算不能推进恢复后的实体。

## 验证入口

[候选测试](<../../tests/application/add-intake-pump.test.ts>)覆盖正负方向、有理数库存及原占用释放。库存、容量、位置或阀输出不满足前提时阻止取液。非完整终态、错误身份或当前实体变化阻止结算。

[发送与持久化测试](<../../tests/application/add-intake-pump-executor.test.ts>)使用[独立模拟夹具](<../../tests/fixtures/add-intake-pump.ts>)。测试串联清洗、准备、来源定位、切阀和实际取液。同步前查询保持原三实体且零发送，完整成功支持重放和同内容重试。

篡改测试分别伪造预留及结算的确认量和库存。私存及合法哈希重放均须拒绝。重放使用当时保存的日志前缀，在设备发送完成后执行。结算同步失败和 UNKNOWN 保留库存占用。恢复用例保存原成功结算，核对正式恢复后的未决库存和旧结算拒绝。

关键验证通过 8 个文件、95 项测试，其中新增 13 项。回归覆盖加水和清洗取液执行器、两类取液持久化、来源定位及来源取液阀。类型检查、构建及 111 份 Schema 生成通过。lint 为 0 条错误、101 条复杂度警告。新增 pumpDelta 复杂度为 12，超过警告阈值 10。
