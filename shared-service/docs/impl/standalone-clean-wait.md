# 独立清洗原期限等待

[等待决策](<../../src/application/tasks/standalone-clean-wait.ts>)和[专用执行器](<../../src/application/tasks/standalone-clean-wait-executor.ts>)落实[原期限等待规格](<../spec/liquid-path-and-cleaning.md>)。本次取液进入 Settle 后，入口读取本次保存的 deadline_at，未到期返回剩余时间，到期只更新任务至 DispenseValve。

## 前提、提交与装配

专用决策通过独立清洗上下文核对运行状态、父身份、当前合法循环和阶段。当前设备、固定清洗来源及库存须与已捕获依赖一致，针筒内容须匹配固定标定和独立策略的精确取液量。

到期采用原 clean_wait 草稿，只更新任务版本、节点下标和阶段，并清空期限。设备、库存、预算、来源及循环保持原值。[静态等待工厂](<../../src/application/tasks/clean-wait-factory.ts>)增加完整动作表，Add 继续按所属阶段选择前后置，Clean 选择专用等待。原私存匹配及重放使用相同工厂和记录时间重算。

[原等待执行器](<../../src/application/tasks/clean-wait-executor.ts>)增加默认 Add 泛型和受保护的身份匹配及准备错误分类。独立子类绑定 Clean 父节点，并沿用原忙碌、阻塞、存储授权及刷盘回执规则。前后置调用方保持原接口。

## 验证入口

[独立等待测试](<../../tests/application/standalone-clean-wait.test.ts>)从实际 AT1、独立模拟 Pico 的定位、切阀及取液结果建立 Settle。验证原期限前 1 ms 零写入，精确到期推进、零发送和完整重放。

其他路径覆盖旧版本与节点、内容及库存依赖失配、提前推进及阶段篡改拒绝、同内容去重、同步前可见性、同步失败保留原期限，以及恢复后旧候选拒绝。执行器准备阶段分别读取空期限及失配库存，均普通拒绝且保持实例可用；恢复合法读值后，同一实例成功推进。

当前验证通过独立等待 7 项、前置取液及等待 23 项、后置取液及等待 10 项、独立取液 7 项，合计 47 项。类型检查、构建及 129 份 Schema 生成通过。lint 为 0 条错误、131 条复杂度警告，其中新增等待决策复杂度为 12，高于现有阈值 10。静态审查未发现确定实现缺陷，指出的准备错误分类覆盖已补齐。

[首次排液阀](<standalone-clean-dispense-valve.md>)已承接 DispenseValve 并进入 ParallelDispense。[首次双泵](<standalone-clean-parallel-pump.md>)已接通。[循环交接](<standalone-clean-cycle.md>)已接通，各次合法等待使用本次保存期限。[连续驱动](<standalone-clean-driver.md>)已组织全部循环和末次抬针，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
