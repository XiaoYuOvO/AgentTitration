# 前置清洗定位的预留与成功结算

## 范围

本切片将[清洗定位决策](<clean-position.md>)装入完整 DeviceUnit，构造任务和设备两实体候选。支持前置清洗的 lift、waste、lower，以及[默认单循环末次抬针](<clean-lift-after.md>)的 lift_after。inspect 和已确认停止的零位移推进使用[纯进度提交](<clean-position-advance.md>)。

候选通过[定位两实体提交](<position-effect-commit.md>)接入写入器。私存和重放按固定动作选择清洗构造器，核对原预留及完整事实链。[清洗发送执行器](<clean-position-executor.md>)负责派发与新鲜查询，正式服务继续保持当前计划子集。

## 共同预留与投影

position-transition-support 模块共用轴选择、单元构造及预留设备候选。模块还提供任务版本更新、两实体候选和成功运动投影。

WaterPositionReservation 复用共同函数，保留原调用接口、错误类型与输出。共同函数不决定父动作的下一阶段。加水和清洗分别维护自身子进度及结算后依赖。

共同逻辑先经加水预留、持久化及取液回归并提交，再接入清洗预留。既有日志格式与原记录保持原值。

## 清洗预留

CleanPositionReservation.create 接收任务、设备、时间、单元及操作 UUID，可复用固定任务定义。入口通过 CleanPositionContext 重新检查父动作、固定策略、空针筒和完整依赖。

定位决策须为 Device。候选命令为 MZ 或 MXY，使用当前资源版本。单元节点采用清洗子节点，计划修订来自当前任务。唯一成员为 task 来源的 none 影响，液路为 preserve。

unit.next_progress 保存成功后的完整添加父进度。父 node_index 增加 1，清洗子阶段采用定位决策结果。父和子 pending_unit_id 保持空值。

预留保持原阶段，将两级 pending_unit_id 设为单元 UUID，并保存 inflight_unit。任务实体版本、task_version 和 progress_seq 各增加 1。

参与轴的位置、板计数及停止依据退为 operation_unknown 候选。旧未知项保持原值。设备实体版本和 device_state_version 各增加 1。参考、能力、许可、模式及未参与资源保持原值。

## 成功结算

不透明预留对象保存运动前上下文及完整候选。[定位两实体提交](<position-effect-commit.md#事实与成功结算>)核对原预留和已持久化的管理意图。派发绑定、事实和刷盘回执共同核对以下身份：

- 单元、操作及服务实例。
- 原通信代次、观察代次及当前通信代次。
- Pico 请求编号及观测事件 UUID。

只接受对应 MZ/MXY 的完整 OK 终态。计量、资源版本及停止依据复用既有运动投影。零步结果继续采用明确的无位移结果。投影使用运动前位置，不把预留未知候选当成功依据。

调用方提供实际结算提交 UUID。成功后采用 unit.next_progress，清空在途单元并按原阶段刷新依赖。初始定位刷新平台、针筒、阀及液路，末次抬针同时保留 WATER 版本及来源依据。任务和设备版本再次增加。时间沿用输入的当前时间。

预算、库存、液路、循环次数和循环下标保持原值。UNKNOWN、拒绝、不完整结果、身份失配及已变化预留均拒绝成功结算。预留原值继续保留，后续处置遵守任务锁定规则。

## 代码与验证

共同函数位于 application/tasks/position-transition-support.ts，清洗预留位于 clean-position-transition.ts。候选输出通过现有设备单元、任务和设备 Schema 校验，并深复制冻结。

关键测试覆盖 MZ/MXY 预留及成功、两级在途标记、运动前基值、完整依赖刷新和业务量保留。零位移、未知结果、错误身份及已变化预留须拒绝。加水纯预留、持久化和取液抬针继续回归。

运行 `npm run typecheck`、`npm run build` 和 `npm run lint`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每轮计数遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
