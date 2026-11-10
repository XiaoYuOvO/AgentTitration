# 前置清洗定位发送执行器

## 范围与入口

CleanPositionExecutor 串联[清洗预留与结算](<clean-position-transition.md>)，并提供[纯进度推进](<clean-position-advance.md>)。CleanPositionQueryExecutor 执行[新鲜查询](<clean-position-query.md>)。调用方依次驱动检查、抬针、平台查询、废液位平移、Z 查询及下针，最终进入 intake_valve。

执行器覆盖初始定位、[末次抬针](<clean-lift-after.md>)及[清洗完成后的父添加推进](<clean-parent-advance.md>)。液路由专用阀和泵执行器衔接，完整添加驱动另行接入。正式服务准入遵守[单加水受理](<service-water.md>)。

## 共同执行核心

[定位执行核心](<../../src/application/tasks/position-executor.ts>)复用现有预留、派发、登记和结算顺序。其 execute 与 advance 共用活动及阻塞状态。[查询执行核心](<../../src/application/tasks/position-query-executor.ts>)复用现有订阅、事实保存及两实体刷新。

请求使用绑定动作成员的泛型类型。加水入口保持原 WaterPositionExecutionRequest、WaterPositionAdvanceRequest 和 WaterPositionQueryRequest；清洗入口绑定 ActionType.Add。结果与诊断代码沿用现有闭合枚举。

[动作范围](<../../src/application/tasks/position-executor-scope.ts>)采用具体浅继承类。Water 范围核对原取排液子节点；PreClean 范围核对 Add 父身份及清洗子节点。范围在装配时固定，候选构造继续使用完整静态定位工厂。

加水执行器保留原构造器及公开方法。清洗的运动和纯进度入口将 CleanPositionError 映射为 invalid_state 拒绝。查询准备故障及未知异常沿用原阻塞规则。

## 请求与执行

请求绑定当前任务版本、父动作及清洗子节点，携带单元、操作和提交 UUID。执行器复制请求及固定快照引用。准备阶段复核当前任务、设备及通信代次。

运动预留刷盘成功后，发送前复核完整两实体、授权和存储代次。设备描述固定任务、动作及单元身份，关联原预留提交。发送意图、登记及终态按既有事实规则保存，成功结算由原预留对象构造。

检查、已确认停止的零位移及清洗 done 的父进度交接通过 advance 提交任务。该入口复核授权及通信代次，并与运动入口共用忙碌和阻塞状态。纯进度提交不发送设备命令。

清洗查询复用当前定位锚点。查询提交前再次核对原实体、授权和通信代次，成功后同时发布任务和设备。运动、纯进度及查询均保留预算、库存和液路原值。定位保留循环字段，清洗 done 交接时清空清洗子进度。

故障沿用[定位派发契约](<water-position-executor.md>)及[查询契约](<water-position-query.md>)。未确认的运动保留完整预留并阻塞实例。执行器不自动重发，端口生命周期由装配层管理。

## 验证

先验证共同核心保留加水定位、零位移及查询主路径。测试夹具允许显式初始动作上下文，加水默认输入保持原值。

清洗测试经真实 AT1 编解码及独立模拟 Pico Worker 串联检查、定位、查询与下针，并完整重放。验证旧请求拒绝、预留同步前不发送、成功身份及完整依赖。故障回归覆盖登记写入失败、通信代次变化和结算失败。循环、预算、库存与液路保持原值。

运行类型检查、构建、Schema 生成和 lint。关键测试按文件运行 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每项功能最多 3 轮关键验证，方案与代码分别提交。
