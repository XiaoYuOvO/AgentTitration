# 前置清洗阀发送链

[CleanValveExecutor](<../../src/application/tasks/clean-valve-executor.ts>)通过[清洗阀持久化](<clean-valve-commit.md>)完成取液阀和[排液阀](<clean-dispense-valve.md>)派发及成功结算，遵守[清洗阀执行规格](<../spec/liquid-path-and-cleaning.md>)。取液阀成功进入 aspirate，排液阀成功进入 parallel_dispense。清洗双泵及完整添加驱动仍待接入。

## 固定范围与共同核心

清洗入口浅继承[ValveExecutor](<../../src/application/tasks/valve-executor.ts>)。[专用请求](<../../src/application/tasks/valve-execution.ts>)保留 ActionType.Add 身份关联，共同结果及错误枚举沿用原阀契约。

[固定范围](<../../src/application/tasks/valve-executor-scope.ts>)核对当前任务版本、动作及下标。清洗要求未完成的 Add、PreClean 父阶段和匹配的清洗子节点。原加水入口继续绑定取排液子节点。

共同核心通过静态工厂创建专用预留对象。准备前提错误直接拒绝，前置清洗上下文错误映射为 invalid_state，实例保持可用。

## 派发与事实结算

共同核心保持[阀发送顺序](<water-valve-executor.md#执行与发布>)。预留刷盘后再次核对两实体、授权和通信代次，再派发原单元。观察订阅在提交命令前建立。

登记失败后，核心仍等待原终态并尝试保存观测。事实策略保留未持久化证据，执行器阻塞后续请求。

原终态与 ticket、登记及已刷盘观测匹配后，由原预留对象构造成功候选。结算刷盘后清空两级在途标记，按结算后设备刷新完整依赖。预算、库存和针筒内容保持原值。

## 模拟与验证入口

[共用运行夹具](<../../tests/fixtures/water-position-runtime.ts>)在初始化阀后刷新已追踪的阀依赖。未追踪阀的定位进度保持原规则，运行期间的依赖继续由实际提交更新。

[清洗阀执行器测试](<../../tests/application/clean-valve-executor.test.ts>)使用独立模拟 Pico Worker。主路径串联检查、抬针、平台查询、废液位平移、Z 查询、下针和取液阀。

测试核对原终态的实际输出及稳定时长，完整重放核对任务、设备和库存。发送门禁验证覆盖以下路径：

- 错误阶段单独验证，阀阶段的旧版本及父节点请求分别在发送前拒绝。
- 加水和清洗执行器双向拒绝另一类有效阀任务。
- 非首循环映射普通拒绝，实例保持可用。
- 预留同步前不发送，忙碌门禁及请求副本保持身份。
- 登记失败后保存原终态，通信代次变化时保留预留。
- 结算同步失败保留在途及未知阀输出，后续请求保持阻塞。

[排液阀接入验证](<clean-dispense-valve.md#验证入口>)通过 5 个文件、70 项测试。原清洗阀发送保留 8 项测试，连续模拟新增排液阀 6 项测试。

类型检查、构建及 107 份 Schema 生成通过。lint 为 0 条错误、95 条复杂度警告。
