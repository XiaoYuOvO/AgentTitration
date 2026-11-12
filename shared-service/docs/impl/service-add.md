# 单添加服务受理与后台继续

[服务动作驱动](<../../src/application/service-task-drivers.ts>)按[受理规格](<../spec/service-add.md>)接入单添加。装配方显式提供 SingleAdd 和 add_factory 后，服务通过原[添加驱动](<add-driver.md>)执行当前任务。

## 纯检查及受理

AddServiceTaskDriver 构造固定任务候选及父节点，再调用原 prepareAddInspectionCommit。检查暂停时，服务在登记前拒绝请求。固定前清洗次数由完整驱动执行，支持[前置多循环](<pre-clean-cycle.md>)。缺少工厂返回前提错误。

检查不发布实体，也不调用工厂。受理记录刷盘后，后台从原 Accepted 实体重新提交检查和启动。实际选量及库存由原 Source 门禁复核。

[服务应用](<../../src/application/service-application.ts>)增加添加工厂选项，并将添加预检错误映射为有限 API 错误。默认能力保持全等待和单 UV。

## 原期限继续与名额

单任务只创建 1 个工厂实例。Waiting 返回后，后台用 clock.sleep 等待当前剩余期限，再读回已发布版本继续。等待位于串行队列外，查询与请求去重保持可用。

完成后，原协调器从已发布终态释放名额。Paused 返回 TaskPaused，任务保留原暂停及名额。阻塞或异常保留原执行错误，不重发失败阶段。

[多批次](<add-multiple-batches.md>)按当前可用量继续取排液。后续库存不足时，服务保留 Source、累计已送量及名额。UNKNOWN 或写入失败保留本批物理预留。请求查询仍返回最初的受理结果。

## 验证入口与运行边界

[服务添加测试](<../../tests/application/service-add.test.ts>)使用[独立设备夹具](<../../tests/fixtures/service-add.ts>)。主流程验证首次受理、原子启动和完整完成。前后清洗用例验证 3 次原期限等待，期间查询、去重及跨用途名额保持可用。

受理同步门禁检查工厂未启动和任务未发布。默认能力、缺失工厂及检查暂停在登记前拒绝。两次前清洗用例核对受理、完成、去重、累计库存和完整重放。运行中暂停、选量不足、写入失败和 UNKNOWN 分别核对名额保留。

[独立运行会话](<runtime-add-service.md>)已发布 single_add，使用同一添加工厂和设备准备。

当前单添加服务共 9 项测试通过。多批次故障保留及相关调用路径的验证结果见[多批次验证](<add-multiple-batches.md#验证结果>)。
