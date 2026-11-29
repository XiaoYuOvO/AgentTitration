# 共用清洗引擎

## 包边界

清洗任务根入口向服务、移液驱动与重放提供具体驱动、控制边界、独立清洗受理与完成、前置清洗交接及滴定循环复核。四个子包各以自己的 `index.ts` 公开接口，包内直接引用实现。事务测试和夹具从所属子包读取预留、结算或草稿接口。

| 子包 | 职责 |
|---|---|
| `shared` | 驱动会话、阶段表、位置依据、等待、取液、单注射泵排放与双泵事务、非末轮循环提交。具体策略提供动作身份匹配、预留、草稿与暂停边界。 |
| `standalone` | 独立清洗的受理、设备策略、循环、控制与完成。 |
| `add` | 添加与加水共用的前置清洗设备适配与循环进度，以及添加后置清洗。前置完成后交回原动作，后置完成后交回添加收尾。 |
| `delivered-post` | 滴加与滴定交付后的清洗。滴定保留视觉会话、终点与独立的重放事件，手动暂停边界按原动作判定。 |

具体清洗策略依赖共用引擎与设备原语。动作层提供状态判定，父任务通过清洗入口完成交接。各阶段的静态处理器表在装配时确定。深层导入检查覆盖四个子包，运行时依赖环检查覆盖任务与动作模块。

## 策略与入口

`CleanDriver` 以 `clean_progress.stage` 选择阶段处理器。添加与加水共用前置清洗上下文，按父动作身份交回药品来源准备或加水取排液。添加后置和独立清洗分别装配所属上下文。滴加与滴定在交付完成后共享[后置清洗策略](../../src/application/tasks/cleaning/delivered-post/delivered-post-clean-driver-scope.ts)，均按原动作身份、废液位和清洗节点执行。滴定的设备执行请求同时核对视觉会话。后置清洗成功后返回所属动作收尾，独立清洗由自己的完成提交结束动作。[清洗驱动](../../src/application/tasks/cleaning/shared/clean-driver.ts) · [策略接口](../../src/application/tasks/cleaning/shared/clean-driver-scope.ts) · [液路与清洗规格](../spec/liquid-path-and-cleaning.md)

添加后置清洗的取液阀、取液泵、排液阀和双泵执行器共用任务版本、动作身份与清洗节点的匹配，每个执行器指定本阶段。前置清洗与独立清洗在后续轮次的取液阀或取液阶段共用已捕获来源和当前配置的复核，各自核对循环数、策略及废液位。

清洗阶段使用各策略的暂停边界与完成读取。父动作保留清洗完成后的交接。清洗和移液驱动通过各包入口装配执行器，共用设备事务按原顺序核对任务、设备及库存。

## 废液位定位

检查后先抬针、平移到策略废液位、再按布局深度下针。各策略完成本阶段的前置检查后，调用 `decideCleanMotion` 取得运动、直接推进或暂停的决策。阶段处理器保留暂停原因，或按本策略更新下一阶段及依赖版本。滴加和滴定后置清洗在末次抬针时传入 X、Y 到位检查，在解析废液位后、决定 Z 轴运动前执行。[清洗定位决策](../../src/application/actions/cleaning/clean-position-motion.ts) · [阶段表](../../src/application/tasks/cleaning/shared/clean-driver-stages.ts)

若先前定位有可追溯的操作与提交，且只缺可查询的位置版本，则执行位置查询。依据和版本更新后再判定下一步。整个清洗循环以废液位为排放目标。[位置查询](position-valve-pump.md#查询与直接推进)

## 取液和等待

取液准备从固定绑定选择注射泵清洗来源与库存，复核废液位、阀、针筒及已发布版本。设置取液阀，执行注射泵有限取液，按确认结果扣除来源液量并确认针筒内容。取液结算保存稳定等待的绝对截止时间。`CleanWaitExecutor` 在截止前返回余时，到期才提交向排液阀阶段推进。切换排液阀的成功结算确认新的 PWM 输出和阀版本，随后按任务快照选择排放执行器。暂停与驱动重入沿用已保存时间。[取液准备](../../src/application/tasks/cleaning/shared/clean-intake-preparation.ts) · [稳定等待](../../src/application/tasks/cleaning/shared/clean-wait-executor.ts)

## 废液排放

单泵路线在废液位复核阀 A、针筒内容、清洗来源版本和排出脉冲。独立清洗与四种附属清洗共用[单泵排放执行器](../../src/application/tasks/cleaning/shared/clean-syringe-dispense.ts)。附属清洗在同一预留中写入父进度与清洗子节点的待执行编号。排液成功后清空针筒，推进清洗并保留父动作的预算与已交付量。清洗水库存已在阀 B 取液时结算。终态缺失时按原操作编号恢复查询，保留已有预留和已确认结算。

双泵路线在排液阀就位后预留组操作，再发送同板 `PAR_SYRINGE_WATER`。成员 0 为注射泵排放，成员 1 为水泵供水。各清洗入口将预留交给同一双泵上下文。上下文匹配两份成员事实、组终态、本次操作、通信纪元、Pico 请求编号及回执，再按固定标定更新设备。水泵绑定的库存引用成员 1 的事实扣减，任务结算同时引用两份成员事实和组事实。成员结果缺失或执行量未知时保留待核对影响。[双泵结算上下文](../../src/application/tasks/cleaning/shared/clean-parallel-context.ts) · [双泵执行器](../../src/application/tasks/cleaning/shared/clean-parallel-pump-executor.ts) · [成员和组观测](../../src/application/tasks/cleaning/shared/clean-parallel-observations.ts)

默认每循环注射泵取液 5 ml，水泵供水 1.75 ml。共用来源的名义消耗为 6.75 ml。两泵联动和这些默认值来自旧固件，实际耗量仍待实机液路核对。[默认值与用途](../spec/liquid-path-and-cleaning.md#三类策略)

## 循环与收尾

双泵结算成功后处于本循环的后抬针阶段。仍有循环时，共用处理器重读注射泵清洗来源库存，由当前策略构造循环草稿，核对提交回执、重复提交编号与存储世代后报告任务版本增量。循环草稿检查废液位、已清空的针筒及最新来源库存，然后递增循环序号并准备下一轮。末轮执行安全抬针，将清洗子进度置为完成阶段。驱动保留末次定位的依据。只有清洗子阶段结束，所属动作才能另行交接或完成。[循环上下文](../../src/application/tasks/cleaning/shared/clean-cycle-context.ts) · [独立清洗完成](../../src/application/tasks/cleaning/standalone/standalone-clean-completion.ts)

三类策略完整收尾确认空针筒，清除可复用药品来源 `last_source` 和失效原因 `invalidated_by`，保存清洗证据。末次抬针后的 `done` 等待独立清洗完成提交。该提交在同一条记录中置 `completed=true`、更新液路版本，并按[清洗规格](../spec/liquid-path-and-cleaning.md)生成跳过依据。添加检查从设备读取依据，校验完成事件、快照和循环数，再决定进入来源准备或前置清洗。添加和滴加的结果保留各自的来源、交付量与清洗进度。滴定在[动作收尾](titration-execution.md#后置清洗与动作交接)保存原终点和已用脉冲。[添加完成](../../src/application/tasks/transfer/add/add-completion.ts) · [滴加完成](../../src/application/tasks/transfer/dropwise/dropwise-completion.ts)
