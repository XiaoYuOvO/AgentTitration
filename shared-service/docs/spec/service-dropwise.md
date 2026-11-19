# 单滴加计划的服务受理

## 范围与显式装配

ServiceApplication 接入仅含一条 Dropwise 的模拟计划，复用[完整父驱动](<dropwise-driver.md>)及可选[后置连续清洗](<dropwise-post-clean-driver.md>)。SupportedPlan.SingleDropwise 的公开值为 single_dropwise；装配方须显式加入 supported_plans 并提供 dropwise_factory，工厂接收原串行业务提交端口和固定快照，返回 DropwiseDriver 的 execute 方法。

默认能力保留 AllWait、SingleUv；正式能力及 CLI/MCP 验收遵守[滴加运行会话](<runtime-dropwise-service.md>)。应用入口仍要求显式工厂和支持集合，预览分析支持完整计划，受理由实际能力决定。

## 受理前纯检查

准备固定任务受理候选与父身份后，调用原 prepareDropwiseInspectionCommit。纯检查只构造候选，不写入、不派发，也不调用工厂。原检查可选择来源或目标；返回 Paused 时在登记前以 PreconditionFailed 拒绝。检查结构错误映射 InvalidState，缺少工厂按原 DropwiseIntakeError 的 PreconditionFailed 映射。

检查仅验证原首次检查前提，不代替来源选量、库存、行程和后置清洗阶段复核。同来源可信余液复用和按需补取沿原领域规则；正次数要求滴加完成后的精确空内容，驱动保持原条件，不增加余液排空步骤。

预检失败不登记请求、不占名额。预检候选不发布；受理刷盘后，后台从 Accepted 原实体再次执行原检查提交。当前状态变化可由原驱动保存普通或锁定暂停。

## 后台执行与原期限

TaskAccepted 刷盘后返回固定 Accepted 结果，再创建一个工厂实例。DropwiseServiceTaskDriver 在每次执行前读回当前任务，携带原动作、下标、父节点及当前 task_version；同一任务全部等待复用同一实例。

Waiting 后用原 deadline_at 与本次 clock.now 计算剩余毫秒数，在串行边界外 clock.sleep。提前醒来继续原期限，份间准备耗时和清洗等待均由原驱动处理。后台等待期间查询和其他请求保持可用。

后置清洗双泵沿用[整组边界控制](<service-clean.md#后台执行与完成>)。整组成功结算清洗库存、两泵状态和清洗子进度，恢复从原循环的安全抬针继续。

药品取液和排液沿用[针筒泵单元边界](<service-water.md#针筒泵单元边界控制>)。登记刷盘后可暂停或取消。完整成功后原子保存计量和管理状态。取液结算来源库存，排液结算当前份及累计量。恢复先完成本批安全抬针，后续份间等待沿用原结算保存的截止时间。取消保留已确认结果并结束当前任务。故障或未知终态保留在途单元和预留供恢复核对。

手动边界暂停等待控制发布或服务退出，后台保留原驱动实例和实验名额。终态发布且驱动退出后归还名额。检查暂停返回 `task_paused`。拒绝、阻塞或异常通过 `execution_blocked` 报告。

重复请求只返回固定受理结果，不创建新工厂、不推进任务。跨用途名额、权限和请求登记复用[应用协调器](<m1-contracts.md#等待与单-uv-的服务应用>)；失败阶段不自动重试。

## 类型、文件与交付顺序

公共 SupportedPlan 枚举增加 SingleDropwise，服务选项增加具体 dropwise_factory，完整静态表增加具体 DropwiseServiceTaskDriver。有限服务失败联合纳入 DropwiseExecutionFailure 和 ServiceDropwiseTaskCode。DropwiseIntakeError 使用完整静态公开错误映射，DropwiseInspectionError 映射 InvalidState，不把异常文本作为错误码。

1. 单独提交本方案、应用契约引用与文档导航。
2. 修改[公共契约](<../../../contracts/src/service-requests.ts>)、[服务应用](<../../src/application/service-application.ts>)和[动作驱动表](<../../src/application/service-task-drivers.ts>)，装配具体驱动及公开错误映射。
3. 新增[设备夹具](<../../tests/fixtures/service-dropwise.ts>)和[服务测试](<../../tests/application/service-dropwise.test.ts>)，使用独立模拟 Pico、真实参考/阀准备、设备库存播种及受控单调逻辑时钟；不预建任务。
4. 只读审查、关键验证后提交实现及 impl 说明。保留用户文件与旧运行数据，M1-G2 全部验收后暂停人工审查。

## 关键验证

- 从 Accepted 实际补取23步，完成固定10份及2次后置清洗。核对575nl药品、10000000nl清洗液和3500000nl WATER，任务/设备/库存及完整重放一致。零清洗路径与完成后后续受理一并覆盖。
- 原份间或清洗等待期间查询、固定请求去重和跨用途名额保持；提前醒来复用原期限及原实例，不重复排液。受理刷盘前零工厂调用和零任务运动。
- 默认能力、缺失工厂及首次检查暂停在登记前拒绝。受理后检查暂停、检查或完成刷盘失败、UNKNOWN 取液或清洗 PAR 保留原阶段、预留、故障码及名额，重复请求不重启。

每项关键测试沿既有夹具暂停并等待心跳后检查零副作用，大 Buffer 使用 equals，运行资源 finally 关闭。测试只覆盖主路径及主要故障。运行 npm run typecheck、npm run generate、npm run lint，并定向回归 ServiceApplication、单添加与独立启动。逐文件执行：

```powershell
node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run shared-service/tests/application/service-dropwise.test.ts --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192
```

关键验证首次计入，最多3轮；第三轮仍未通过则暂停本功能并与用户协商。
