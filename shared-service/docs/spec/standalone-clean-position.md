# 独立清洗初始定位

## 范围

独立清洗使用自身的 cycles 和固定 standalone_clean 配置，行为遵守[清洗策略](<action-behavior.md#清洗策略>)。本增量提供检查、抬针、废液位定位和下针的纯候选，成功后交给取液阀阶段。定位运动复用[共用运动核心](<clean-position.md#共用运动核心>)。

设备候选通过[独立定位预留与成功结算](<standalone-clean-position-transition.md>)接入任务、设备两实体提交及重放。[定位执行器](<standalone-clean-position-executor.md>)负责检查、零位移推进、新鲜查询和派发。液路循环与服务受理由后续增量装配，正式服务能力保持当前已装配范围。

## 专用上下文

StandaloneCleanContext 保存 ValidatedTaskDefinition、当前任务、设备和独立清洗进度。工厂先验证完整固定任务，再通过 current 复核本次动态实体；任务和设备深复制并冻结。输入须满足以下条件：

- 任务处于 running，暂停及在途为空，取消意图为 false。
- 当前计划动作和进度均为 clean，动作 UUID 与下标匹配任务，进度尚未完成且没有在途单元。
- strategy 为 standalone，cycle_count 等于动作 cycles，waste_id 等于固定 standalone_clean 配置；循环下标处于有效范围。
- node_index 可以安全增加 1。

StandaloneCleanPositionContext 只接收首次循环的 inspect、lift、waste 和 lower，deadline_at 必须为空。其他阶段交给所属液路或收尾实现，当前入口抛 StandaloneCleanError。普通添加及其清洗子进度继续使用各自上下文。

## 决策与依赖

每次决策复核精确空针筒和设备未决影响。未知余量及未决影响返回锁定的 device_unknown；已知非空或保存依赖与当前依赖不一致时返回普通 precondition_failed。初始定位依赖使用 intakeDependencyVersions(device, [])，覆盖设备、平台、三轴、针筒、阀和液路版本。

| 当前阶段 | 操作 | 成功候选阶段 |
|---|---|---|
| inspect | 解析本策略废液位 | lift |
| lift | Z 回安全高度 0 | waste |
| waste | 在安全高度移动 XY 到废液位 | lower |
| lower | Z 到本策略废液深度 | intake_valve |

完整静态处理器表在模块装配时构造，4 个阶段分别使用具体处理器类。3 个运动阶段调用 PositionMotionContext，沿用当前参考、运动许可、能力、行程和版本门禁。废液位解析失败返回普通前提暂停。零位移只在停止已确认时推进，否则保留零步运动候选。

成功候选只增加独立清洗 node_index、更新 stage 和 dependency_versions，保留动作与节点身份、循环次数和下标。暂停保留原进度。结果深复制并冻结，输入任务、设备、预算和库存均保持原值。设备候选的下一进度须等待完整运动成功并提交后才可采用。

## 实现与验证

专用上下文放在 application/actions/standalone-clean-context.ts，定位决策放在 standalone-clean-position.ts。夹具使用独立 clean 父进度，测试覆盖 4 个阶段、本策略配置、零步停止依据、空针筒、依赖变化和错误进度。回归原前置清洗及通用定位决策。

运行类型检查、构建及 Schema 生成、lint，并逐文件执行受影响关键测试。测试命令使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。本增量关键验证从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
