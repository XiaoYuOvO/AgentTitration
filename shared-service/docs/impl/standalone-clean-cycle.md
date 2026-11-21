# 独立清洗循环交接

[循环上下文](<../../src/application/tasks/standalone-clean-cycle-context.ts>)和[单任务候选](<../../src/application/tasks/standalone-clean-cycle.ts>)落实[循环规格](<../spec/liquid-path-and-cleaning.md>)。独立双泵成功后，非末次 LiftAfter 零发送推进到下一次 IntakeValve，末次保留 LiftAfter。

## 循环与后续取液

独立循环上下文通过固定父身份核对阶段、空期限、合法次数及尚有下一次循环，并复用来源检查。[共用循环上下文](<../../src/application/tasks/clean-cycle-context.ts>)复核当前双泵依赖、空针筒、两泵停止和位置、废液位及清洗液库存版本。独立父进度同时提供清洗字段，原前后置调用保持原行为。

循环提交只增加循环和节点下标、任务版本及进度序号，阶段为 IntakeValve，依赖从双泵切回只含清洗液的 intakeDependencyVersions。设备、库存、液路和预算保持原值。

[独立父上下文](<../../src/application/actions/standalone-clean-context.ts>)在后续取液阶段复核唯一清洗液来源、批次、来源版本及库存身份。取液阀保留该依赖，取液泵重新读取当前库存并核对原捕获版本。Settle、排液阀和双泵接受各次合法循环，继续复用原内容和现场检查。每次取液成功按实际结算时间保存本次等待期限，原等待读取已保存值。

## 闭合提交、私存和恢复

[提交契约](<../../../contracts/src/simulation-commit.ts>)增加 clean_cycle 单任务草稿及记录。载荷保存设备和清洗库存身份、预期版本及时间，关联保留任务、动作和操作身份，事实及结算键为空。[完整操作校验表](<../../src/infrastructure/persistence/effect-operation-validation.ts>)、业务校验、日志 Codec 及 Schema 生成使用同一闭合变体。

[循环匹配器](<../../src/infrastructure/persistence/business-clean-cycle-matching.ts>)从当前私存实体重新构造全部候选，核对设备和库存版本、全部任务空在途及完整替换值。[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在发布前执行专用循环检查。重放使用同一匹配器和记录时间。

同步成功后发布任务，同内容重试返回原回执。同步失败保留 LiftAfter。正式恢复中断任务后，旧循环候选拒绝。

## 验证入口

[循环测试](<../../tests/application/standalone-clean-cycle.test.ts>)使用实际 AT1 与独立 Pico Worker 连续执行两次完整取液、等待、排液阀及双泵。覆盖共享和独立来源，累计每次 1 ml 清洗液与 157500 nl WATER，保留其他 1/3 nl 占用；循环交接零发送，第二次成功仍处于末次 LiftAfter。

主要路径还覆盖本次新期限、后续取液库存版本失配、末次拒绝、私存和合法哈希重放篡改、同内容去重、同步可见性与失败，以及恢复后旧提交拒绝。后续取液阀和泵均通过实际执行器验证空、多项及失配来源在发送前普通拒绝，同一实例恢复后可继续；来源版本篡改在私存和合法哈希重放中拒绝。

正式恢复沿用原库存规则：有其他 1/3 nl 占用的 WATER 库存退为未知并保留原余额候选及占用；无占用、无未决影响的独立清洗库存保持原值。

当前关键验证通过独立循环 8 项、前置循环 4 项、后置循环 5 项、后置循环持久化 6 项、独立取液 7 项、独立等待 7 项和独立双泵 10 项，合计 47 项。类型检查、构建及 131 份 Schema 生成通过。lint 为 0 条错误、133 条复杂度警告，本轮新增循环匹配器警告。静态审查未发现确定实现缺陷，指出的来源负向覆盖已补齐。

[末次抬针](<standalone-clean-lift-after.md>)承接最后一次 LiftAfter，成功进入未完成的 Done。[连续驱动](<standalone-clean-driver.md>)组织各次交接，[正式运行时](<runtime-clean-service.md>)通过应用服务完成父收尾。
