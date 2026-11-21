# 单独立清洗服务受理

[应用服务](<../../src/application/service-application.ts>)按[单 Clean 规格](<../spec/liquid-path-and-cleaning.md>)提供显式 single_clean 能力。装配方同时提供 supported_plans 和 clean_factory；默认能力及正式运行时保持已有装配。

## 受理和执行

[CleanServiceTaskDriver](<../../src/application/service-task-drivers.ts>)只匹配一条 Clean。原任务准入构造固定计划与资源候选，原 preparePositionAdvance 对 Accepted 空进度作纯预检。首次 Inspect 检查废液位、已知空针筒、初始依赖与未决影响，后续阶段继续复核本次机械和液路前提。定位错误转换为有限 API 错误，预检不创建工厂、不写入、不发送。

受理刷盘后返回固定 Accepted 结果，后台只创建一个[独立驱动](<standalone-clean-driver.md>)实例。每次调用前读回当前 task_version；原期限未到时在串行提交边界外 sleep，提前醒来仍沿用原期限和实例。请求去重与跨用途名额由原协调器负责。

## 父动作收尾

驱动成功返回未完成 Done，服务读回任务与设备并调用[原父收尾](<standalone-clean-completion.md>)。提交前捕获当前可写存储代次，使用串行提交端口；回执必须刷盘成功或为同提交回执，且代次一致。发布任务和设备须等于完整替换值。

协调器要求后台无错误且读回任务终态，才释放名额。首次推进、双泵或父收尾失败时，task.get.execution_blocked 保留有限故障码和当前名额；重复请求返回原受理结果。父收尾同步失败报告 clean_completion_not_durable，保持未完成 Done。完成已发布但回执代次或设备读回失配时，任务查询仍显示真实终态，同时保留 storage_epoch_changed 或 state_changed 及当前名额。

## 验证入口

[服务夹具](<../../tests/fixtures/service-clean.ts>)使用实际 AT1 与独立模拟 Pico，只初始化设备和库存。原凭据、请求登记、阀和两泵准备、周期 PING 与权威日志均采用现有实现；受控时钟推进保存期限。

[服务测试](<../../tests/application/service-clean.test.ts>)覆盖：

- Accepted 到两次循环及父收尾，精确库存、完整实体重放、固定受理结果及完成后名额释放。
- 等待期间查询、去重、跨用途名额和提前醒来，同一工厂实例继续。
- 受理同步前零工厂调用及零运动，默认能力、缺失工厂和非空针筒在登记前拒绝。
- 首次推进同步失败、双泵 UNKNOWN 与父收尾同步失败保留原阶段、名额和受理结果。
- 真实完成提交已发布后，错误代次回执或设备读回失配仍保留故障与名额，原日志和任务结果完整重放。

[正式运行时](<runtime-clean-service.md>)已装配该工厂并发布 single_clean，CLI/MCP 复用同一应用服务和权威记录。
