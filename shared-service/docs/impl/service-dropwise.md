# 单滴加服务受理与后台继续

[服务动作驱动](<../../src/application/service-task-drivers.ts>)按[受理规格](<../spec/service-dropwise.md>)装配单滴加。提供 SingleDropwise 及 dropwise_factory 后，服务使用[完整滴加驱动](<dropwise-driver.md>)，复用真实来源补取、固定分份、原期限和可选后置清洗。

## 受理与纯检查

DropwiseServiceTaskDriver 先生成固定受理候选及父身份，再调用原 prepareDropwiseInspectionCommit。检查返回暂停时在登记前拒绝，候选保持未发布，不调用工厂。缺少工厂沿 DropwiseIntakeError.PreconditionFailed，检查结构错误沿 DropwiseInspectionError 映射有限公开码。

[服务应用](<../../src/application/service-application.ts>)仅增加具体工厂和完整错误映射；权限、固定资源、请求登记及唯一名额沿原协调器。默认能力保留 AllWait 和 SingleUv。[正式滴加运行会话](<runtime-dropwise-service.md>)已装配该工厂，能力和 CLI/MCP 验收由运行会话维护。

## 单实例与原期限

受理刷盘并核对发布后，后台创建一个原父驱动。每次执行前从串行提交端口读取当前 task_version，身份保持原动作、下标和父节点。Waiting 直接用原 deadline_at 计算余量并在串行边界外 sleep，提前醒来继续同一实例及原期限。

Succeeded 表示原父动作及任务已完成，服务不追加 Complete。Paused 返回 ServiceDropwiseTaskCode.TaskPaused，任务保持原持久暂停；其他失败保留原有限故障码。协调器只在无错误返回且已发布终态时释放名额，重复请求始终返回原固定受理结果。

## 关键验证入口

[服务测试](<../../tests/application/service-dropwise.test.ts>)使用[独立设备夹具](<../../tests/fixtures/service-dropwise.ts>)：实际模拟 Worker 执行三轴、SYRINGE、WATER 参考及阀准备，只播种设备和库存。工厂返回真实 DropwiseDriver；应用与驱动使用同一受控时钟，sleep 只推进逻辑时间。

主要调用路径包括：

- 从 Accepted 精确空内容实际补23步，完成固定10份，分别执行零次或两次后置清洗；核对预算、575nl药品、10000000nl清洗液和3500000nl WATER、空针筒、安全 Z0、单 Complete 及全部实体重放。
- 等待期间查询、去重、跨用途名额和提前1ms醒来；核对原期限、剩余1ms、同一实例和当前版本，早到窗口零日志和发送。完成后后续等待任务可受理。
- 受理刷盘前零工厂和发送；默认能力、缺少工厂、异源余液及未知内容在登记前拒绝。运行暂停、检查或最终完成刷盘失败、UNKNOWN 取液及清洗 PAR 保留原阶段、故障码、预留和名额，重复请求不重启。

刷盘失败用例仅模拟应用准入门恢复可写以单独核对名额；实际写入器和设备策略保持故障状态。完整重放只对正常及 UNKNOWN 的已刷盘发布链断言，不将未确认刷盘尾部当成已发布状态。零日志窗口先停止并等待心跳，全部资源 finally 关闭。

首轮4个文件共23项关键测试通过：新增单滴加10项、原服务应用3项、单添加9项及正式独立服务等待/UV启动重启主路径1项。独立启动文件仅定向执行该主路径，其余11项保持跳过。类型检查、构建及149份契约生成通过，lint为0错误、164条警告。生产及测试经只读静态审查，无确定缺陷或主路径关键遗漏。
