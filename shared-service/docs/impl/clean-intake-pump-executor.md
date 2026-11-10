# 清洗针筒取液发送链

[CleanIntakePumpExecutor](<../../src/application/tasks/clean-intake-pump-executor.ts>)按[清洗取液执行规格](<../spec/clean-intake-pump-executor.md>)完成三实体预留、针筒派发及原终态结算。成功后保存清洗液及 settle 截止时间。[原期限等待](<clean-wait.md>)已接入，[双泵发送](<clean-parallel-pump-executor.md>)已接入，完整添加驱动仍待接入。

## 固定身份与来源

清洗入口浅继承[共同取液核心](<../../src/application/tasks/intake-pump-executor.ts>)。[具体请求](<../../src/application/tasks/intake-pump-execution.ts>)保留 ActionType.Add 的身份关联，结果及错误码沿用原泵契约。

[清洗范围](<../../src/application/tasks/intake-pump-executor-scope.ts>)要求未完成的 Add、PreClean 父阶段和清洗子节点。范围复核任务版本、动作身份及下标，并从固定快照的 syringe_clean 读取库存。加水范围继续读取 valve_water。

[静态候选工厂](<../../src/application/tasks/intake-pump-reservation.ts>)构造专用清洗预留，复核取液阶段及实时前提。准备前提不符时直接拒绝，清洗上下文错误映射为 invalid_state，实例保持可用。

## 派发与三实体结算

[共同核心](<water-intake-pump-executor.md>)在预留刷盘后核对三实体及代次，随后订阅本操作首个终态，再派发原 PMOVE SYRINGE。命令保留固定清洗脉冲和资源方向，发送意图引用原预留提交。

登记保存失败后仍尝试保存原终态。原终态与 ticket、登记及已保存事实匹配后，由原不透明预留构造[三实体结算](<clean-intake-pump-commit.md>)。

成功确认清洗量及来源，扣减库存并释放本次占用。目标预算及上一完整动作保持原值，旧跳过依据清空。清洗进入 settle，原截止时间按结算时刻及固定等待时长生成。

预留发布后的失败保留在途、未知内容及库存占用。实例保存原阻塞代码，后续调用返回 executor_blocked。结束时解除本操作订阅。

## 模拟验证入口

[清洗取液发送测试](<../../tests/application/clean-intake-pump-executor.test.ts>)使用独立模拟 Pico Worker。主路径串联检查、抬针、平台查询、废液位平移、Z 查询、下针、取液阀及针筒运动。

初始化夹具保留已捕获的针筒版本，并实际初始化板端参考。清洗来源配置为库存 44，加水来源配置为库存 43。测试核对只读取清洗来源，实际取液 200000 脉冲确认 5 ml，独立于添加目标量。

完整日志重放核对三实体及原截止时间。关键验证包括：

- 错误阶段、旧版本、父节点和缺失库存的发送前拒绝。
- 非首循环错误的普通拒绝，以及清洗和加水入口双向拒绝。
- 预留同步前不发送、忙碌门禁和请求副本。
- 登记失败后的原终态保留、存储代次变化及结算同步失败。

共同核心的三实体变化、授权撤销及 UNKNOWN 由[原加水测试](<../../tests/application/water-intake-pump-executor.test.ts>)验证。共同核心另通过完整加水驱动的 20 项兼容回归。

清洗入口第 1 轮通过 4 个文件、46 项测试，其中清洗发送新增 8 项。回归覆盖原加水取液发送、清洗三实体持久化和清洗阀发送。类型检查、构建及 105 份 Schema 生成通过。lint 为 0 条错误、94 条复杂度警告。
