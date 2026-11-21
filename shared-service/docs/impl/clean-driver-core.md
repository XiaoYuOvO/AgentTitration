# 清洗连续驱动共用核心

[CleanDriver](<../../src/application/tasks/clean-driver.ts>)按[共用规格](<../spec/liquid-path-and-cleaning.md>)组织前、后置及独立清洗。[前置驱动](<pre-clean-driver.md>)、[后置驱动](<post-clean-driver.md>)、[独立驱动](<standalone-clean-driver.md>)与[滴加后置驱动](<dropwise-post-clean-driver.md>)分别装配所属领域上下文与执行器。

## 固定范围和处理器

[CleanDriverScope](<../../src/application/tasks/clean-driver-scope.ts>)定义初始捕获、当前读取、执行器和阶段表。上下文提供固定定义及当前实体，执行器视图只要求实际调用的方法。

[共用阶段](<../../src/application/tasks/clean-driver-stages.ts>)覆盖 11 个 CleanStage。位置决策表固定选择运动、纯推进或暂停处理器。范围只替换 LiftAfter 处理器，其他阶段共用。

循环提交分别保留在[后置阶段模块](<../../src/application/tasks/post-clean-driver-stages.ts>)和[独立阶段模块](<../../src/application/tasks/standalone-clean-driver-stages.ts>)。非末次交接至下一取液阀，末次复用位置处理器。前置直接使用位置处理器。

[共用执行契约](<../../src/application/tasks/clean-driver-execution.ts>)维护状态、有限失败联合及错误类。请求、范围、阶段服务与执行器保留 Add/Clean/Dropwise 类型关联，默认 Add。各范围的契约按所属名称导出同一枚举及具体请求类型。

## 会话与发布检查

核心保存忙碌、阻塞、阶段及原期限状态。构造时复制快照引用，执行时复制请求。Waiting 解除忙碌，并保留固定定义和两种代次。

继续调用使用当前任务版本。核心在每步前检查普通授权及通信代次。成功后读回任务和设备，核对任务存储版本、task_version 及设备版本增量。

运动和阀泵的任务、设备各增加 2。查询各增加 1。纯推进、等待到期和循环交接只使任务增加 1。库存第三实体继续由原执行器结算。

未到原期限时，实体和日志保持原值。Done 再次读回完成前提，返回当前任务及末次定位关联。故障保留原错误，后续调用返回 DriverBlocked。

## 验证入口

[前置主流程测试](<../../tests/application/pre-clean-driver.test.ts>)验证独立 Worker 清洗、原父推进及来源取液。[后置主流程测试](<../../tests/application/post-clean-driver.test.ts>)回归原多循环、期限等待及故障行为。[独立主流程测试](<../../tests/application/standalone-clean-driver.test.ts>)从 Inspect 完成全部循环并由调用方提交父收尾，验证等待、库存及故障停止。
