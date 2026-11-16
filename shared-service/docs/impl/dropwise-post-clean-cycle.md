# 滴加后置清洗循环交接实现

本实现遵守[循环交接规格](<../spec/dropwise-post-clean-cycle.md>)。双泵成功后仍有下一循环时，零发送地将LiftAfter推进IntakeValve，XYZ保持废液位深度；最后一次交给[末次抬针与父完成](<dropwise-post-clean-lift-after.md>)。

## 来源与受控上下文

[DropwisePostCleanContext](<../../src/application/actions/dropwise-post-clean-context.ts>)共同捕获接受固定次数内的合法下标。create保持首循环及原药品来源，createIntake按首循环药品来源、后续清洗液来源区分，createFilled、createDispenseValve和createParallel保持各自阶段及期限规则。

[DropwisePostCleanCycleContext](<../../src/application/tasks/dropwise-post-clean-cycle-context.ts>)通过createCycle限定非末次LiftAfter及完整清洗液/WATER来源，浅继承原[循环核心](<../../src/application/tasks/clean-cycle-context.ts>)复核完整双泵依赖、空内容、设备和废液位深度，以及当前清洗液库存版本。交接后来源从共用1项或独立2项折为清洗液1项，使用intakeDependencyVersions；下一次PAR再捕获WATER。

[吸液上下文](<../../src/application/tasks/dropwise-post-clean-intake-pump-context.ts>)在后续循环额外比较完整当前依赖，实时清洗液库存版本改变时拒绝旧捕获。首循环保持原药品到清洗液的切换规则。

## 提交及日志装配

[prepareDropwisePostCleanCycleCommit](<../../src/application/tasks/dropwise-post-clean-cycle.ts>)只更新任务，增加cycle_index、父node_index、任务版本及进度序号，清洗节点保持，阶段切回IntakeValve。设备、库存、最终份、已送量和药品预算均保持。

[生命周期契约](<../../../contracts/src/dropwise-lifecycle-commit.ts>)新增ContinuePostClean及闭合提交/记录Schema，携带当前设备、清洗液库存及父子节点身份。分支验证器、私存匹配器和日志codec装配相同7分支；[生成入口](<../../../scripts/generate.mjs>)导出新Schema。私存和合法hash重放从当前实体及原now_ms重算，原动作和旧日志分支保持。

## 关键验证

[纯夹具](<../../tests/fixtures/dropwise-post-clean-cycle.ts>)由真实纯PAR成功得到LiftAfter，复用原阀、吸液、等待、排液阀和PAR完成第二循环。测试核对单任务及依赖交接、精确增量、旧清洗液版本拒绝和末次不能再交接。

[运行测试](<../../tests/application/dropwise-post-clean-cycle-executor.test.ts>)保持Accepted真实10份和两次完整液路。清洗液共10000000nl，WATER共3500000nl；同源合扣13500000nl，独立来源分别扣减。交接窗口发送增量0，设备和库存保持原值；每次PAR各保存3个独立事实，并全日志重放。关键故障覆盖同步门禁及失败、5种关键候选篡改私存/合法hash重放拒绝、正式恢复后旧交接拒绝。大Buffer比较使用equals。

两轮内9个文件共66项关键测试通过：新增纯候选5项、运行6项；回归滴加双泵7项、吸液8项、取液阀13项、排液阀7项、添加后置循环5项及持久化6项、滴加零清洗完成9项。首轮后仅将安全篡改测试输入克隆为可变未发布副本，第二轮只重跑这一项，生产保持。

类型检查、构建及149份契约生成通过，lint为0错误、162条警告。生产只读审查发现的后续吸液库存版本检查已补齐，经独立静态复核和旧版本拒绝回归验证；测试只读审查未发现其他确定问题或关键缺失。
