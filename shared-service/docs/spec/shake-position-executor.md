# 振荡单元派发与停留推进

## 范围

ShakePositionExecutor 以独立振荡身份范围复用[定位执行核心](<water-position-executor.md>)，执行[振荡半程预留](<shake-transition.md>)及停留到期推进。固定起点、进度、物理候选与成功结算沿用已提交规则。本增量打通实际设备端口与模拟 Pico，循环调度、父结果和正式服务准入后续接入。

## 请求与范围

PositionAction 子集加入 ActionType.Shake。执行请求采用 PositionExecutionRequest<ActionType.Shake>，绑定任务版本及父动作 action_id、action_index、node_id；advance 采用对应类型，携带操作和提交 UUID。其他执行器继续使用各自单成员动作范围。[排液共用核心](<dispense-driver-core.md>)使用独立 DispenseAction 子集，保持加水与添加的阀、泵装配范围。

具体 ShakePositionScope 核对当前进度为未完成振荡、请求任务版本与三项身份相同。任务运行状态、当前固定动作、循环数、阶段和动态设备前提仍由振荡专用上下文验证。旧版本、旧节点及错误动作在发送前拒绝；已完成进度拒绝继续派发。

## 派发与原子结算

薄层 ShakePositionExecutor 装配固定的振荡范围并复用 PositionExecutor。完整预留同步成功后才派发，发送前再次核对授权、存储代次、通信代次和两实体预留。命令仅由振荡预留构造，资源为 RACK，原预留 UUID 进入发送意图。

设备端口刷盘 send_intent，执行器按原流程保存 protocol_registered 与原始终态。只接受同操作、同代次、同编号且与 ticket 一致的终态。完整 OK 结算经私存重算与同步发布后返回成功；往程进入 Dwell，回程更新循环。

advance 不发送设备命令。到期前返回原 PreconditionFailed，实例可继续接受到期请求；到期后仅发布 Return 任务进度，再验证授权与通信代次。版本及身份随每次已发布任务更新。

UNKNOWN、登记/终态保存失败、预留或结算不持久、代次变化沿用共同执行核心的阻塞规则，保留在途单元及未知候选。实例不自动重发，事实和库存保持原有规则。

## 验证

新增实际模拟 Pico 与正式 DevicePort 用例，显式 SYNC、RACK REF 和 ARM 后，使用同代次可信模拟夹具建立任务及设备。参考建立位置但累计板计数为零，夹具与板端保持一致。

验证连续完整往返、固定起点、正反位移、停留到期前拒绝且不发送、到期后纯任务推进、原事实刷盘和完整重放。关键失败覆盖旧版本/节点拒绝、预留同步前不发送及失败不派发、UNKNOWN 保留预留并阻塞重复执行。复用原加水发送链及振荡持久化回归。

测试共用振荡夹具，固定数据继续在原边界验证。实现位于应用层任务目录，测试位于应用及持久化目录；不增加依赖。执行 npm run typecheck、npm run generate（含构建与 Schema）、npm run lint，测试用 node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。每功能最多 3 轮关键验证，方案与代码分别提交。
