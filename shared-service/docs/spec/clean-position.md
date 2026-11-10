# 前置清洗的废液位定位

## 范围

添加的[前置清洗选择](<add-inspection.md>)进入 pre_clean 后，依次抬针、定位废液位及下针。默认机械步骤遵守[清洗策略](<action-behavior.md#清洗策略>)。

定位候选覆盖初始废液位定位及[默认单循环末次抬针](<clean-lift-after.md>)。清洗 done 通过[父添加推进](<clean-parent-advance.md>)交接到 Source。液路由专用阀和泵执行器衔接。正式服务在完整添加驱动接通后开放添加。

## 共用运动核心

PositionMotionContext 以私有构造保存固定任务及本次设备输入。工厂校验设备、预期定位依赖和位置请求，深复制动态输入。目标从固定任务重新解析。

核心按 lift、move、lower、lift_after 使用完整静态处理器表。输出为设备命令、advance 或 pause，不携带动作进度。就绪、版本、行程与零步停止依据遵守[定位契约](<transfer-position.md>)。

nextTransferPosition 保留原输入及输出。适配层核对取排液进度和位置身份，并映射成功后的 TransferStage。安全抬针仍在成功后进入 valve。原错误、依赖函数及 advance 标识沿用原导出。

重构先经定位与加水回归并提交，再接入清洗候选。存储格式和既有运行数据保持原值。

## 清洗上下文

CleanPositionContext 使用 ValidatedTaskDefinition.current 取得当前任务。输入须满足以下条件：

- 任务处于 running，暂停及在途单元为空，取消意图为 false。
- 当前动作及父进度为添加，父阶段为 pre_clean。
- 父、子身份有效，在途标记为空，传输子进度为空。
- 清洗策略为 pre，循环次数与废液位匹配固定 pre_clean 配置。
- 处于第 1 个循环的 inspect、lift、waste、lower，或默认单循环的 lift_after、done。

定位不改变添加量、预算、库存和清洗循环下标。液路阶段由专用执行器处理，损坏进度抛 CleanPositionError。

每次决策先复核空针筒。未知余量或设备未决影响返回锁定的 device_unknown，已知非空返回普通 precondition_failed。初始定位核对平台、针筒、阀及液路依赖；末次抬针还保留 WATER 版本与完整来源依据，并复核两泵已停止。依赖变化时暂停，清洗不能替代核对。

## 阶段映射与候选

| 当前清洗阶段 | 运动或推进 | 成功后的进度 |
|---|---|---|
| inspect | 校验并解析固定废液位 | lift |
| lift | Z 到安全高度 0 | waste |
| waste | 在安全高度移动 XY 到废液位 | lower |
| lower | Z 到配置废液深度 | intake_valve |
| lift_after | Z 到安全高度 0 | 清洗 done |
| done | 复核完成前提并交接父动作 | 父 Source，清洗子进度为空 |

inspect 和 done 只生成 advance。其余阶段复用 PositionMotionContext。零位移只有停止已确认时直接推进；否则生成零步运动。废液位不依赖实验目标管或来源深度。

成功候选将父 node_index 增加 1，并刷新依赖。定位阶段保留清洗节点及循环计数；done 交接时清空清洗子进度。所有业务量保持原值，pause 保留原进度。结果深复制并冻结。

候选不直接发布或派发。[定位预留与结算](<clean-position-transition.md>)将 Device 候选装入完整单元。只有原运动完整成功并提交后，才可采用下一进度。[发送执行器](<clean-position-executor.md>)通过写入器私存重算候选，并以结算后的设备刷新依赖。

## 代码与验证

共用核心位于 application/actions/position-motion.ts，适配层保留 transfer-position.ts。前置清洗的上下文与决策位于 clean-position.ts。

先运行定位决策、取液抬针、定位预留和零位移回归。清洗测试覆盖检查到阀前的阶段映射、废液位深度、零步停止确认、依赖变化及精确余量门禁。

运行 `npm run typecheck`、`npm run build` 和 `npm run lint`。关键测试使用 `node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试文件> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192`。每轮计数遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
