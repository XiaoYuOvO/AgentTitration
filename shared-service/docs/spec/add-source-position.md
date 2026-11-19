# 添加首次网格来源定位

## 范围

[首次取液准备提交](<add-intake-commit.md>)成功后，父添加保持 Source。本功能接通传输子进度 lift、move、lower，并在来源深度进入 valve。定位复用[取排液定位](<transfer-position.md>)及[两实体提交](<position-effect-commit.md>)，预算、库存和液路保持原值。

AddSourcePositionExecutor 及来源查询执行器复用原定位发送与查询流程。[来源取液驱动](<add-intake-driver.md>)连续串联切阀、取液和安全抬针。正式服务的计划准入由服务装配决定。

## 来源上下文

AddSourceContext 保存固定任务及当前任务和设备的冻结副本，供定位与[首次取液阀](<add-intake-valve.md>)共用。AddSourcePositionContext 浅继承共用上下文，继续限定 lift、move、lower。任务须为 running，暂停、取消、在途及两级 pending_unit_id 均为空。当前动作和父进度须为添加，身份和下标匹配，父阶段为 Source，清洗子进度为空。

传输方向须为 aspirate，位置须匹配传输来源。批次下标和累计已送量遵守[多批次规则](<add-multiple-batches.md#累计量与批次约束>)。selected_steps 须等于父 batch_steps，大于 0 且不超过剩余量，confirmed_steps 为 0。

来源按固定添加参数的网格坐标唯一匹配活跃 Grid 容器。传输来源、批次和标定须匹配固定快照。父进度恰好捕获该来源及库存身份和版本。唯一预算须匹配请求纳升和针筒标定，已用脉冲等于累计已送量，预留为 0，总脉冲须匹配原量化结果。

来源请求从固定动作取得 depth_z，通过原位置解析器重新解析。定位沿用准备时捕获的库存版本，不重新选量。实际取液前另行复核当前库存。

## 决策及依赖

上下文先检查空针筒及当前针筒前提。液路、针筒位置或停止依据未知，或设备存在未决影响时，返回锁定的 device_unknown。已知非空针筒或完整依赖变化时，返回 precondition_failed。针筒能力、参考、停止及版本不足时，返回 device_not_ready。

完整依赖使用 intakeDependencyVersions，保留药品来源与库存版本。定位核心单独比较三轴和平台依赖。运动模式、许可、安全高度、速度、行程、位移及版本门禁沿用原定位核心。

nextAddSourcePosition 返回具体命令、零位移推进或暂停候选。成功候选增加父 node_index，并按原阶段顺序更新传输子进度。暂停保留原进度。候选经 AddProgressSchema 校验并冻结。

## 预留及成功结算

AddSourcePositionReservation 消费原单元与操作身份。预留记录完整 DeviceUnit，将父和传输子进度标为在途。参与轴退为原 operation_unknown 候选。任务和设备版本沿用原两实体规则。

成功结算核对原设备预留、当前任务及[管理意图](<service-add.md#后台执行与等待>)、持久化事实和派发身份。运动投影用预留前基值核对 MXY/MZ 的 OK 完整终态及版本，刷新取液依赖，清空在途并保存下一阶段和任务状态。库存捕获版本、选量和预算保持原值。

已确认停止的零位移由 prepareAddSourcePositionAdvance 生成原 PositionAdvance 草稿。停止依据不足时仍建立零步运动预留。

## 工厂及发送

原定位工厂按 ActionType 装配。添加工厂再按完整 AddStage 静态表分派，PreClean 保留原清洗工厂，Source 使用来源工厂，其余阶段保持未支持。

AddSourcePositionQueryContext 复用原查询核心。lift 和 lower 缺少 Z 版本时查询 STATE Z；move 缺少平台版本时查询 STATE PLATFORM。查询复核来源上下文的针筒、预算和完整依赖，按原锚点及事实顺序刷新两实体。原阶段、选量及库存捕获版本保持原值。

AddSourcePositionQueryExecutor 与定位执行器使用相同来源范围。定位成功结算及零位移推进均可建立查询锚点。查询成功后保留完整取液依赖，拒绝旧锚点及篡改来源依赖。

原私存预留、成功结算、纯进度及重放调用同一工厂，因此均从原任务和设备重算。AddSourcePositionExecutor 使用单独范围，核对 Source、动作身份、任务版本及传输节点。原 CleanPositionExecutor 继续限定 PreClean。

发送沿用原顺序：预留刷盘、发送意图、登记、观测、成功结算。存储故障阻止继续发送。UNKNOWN 或未持久化终态保留预留，并阻塞执行器。

## 验证

关键验证覆盖三个定位阶段、固定网格与深度、完整来源依赖及零位移推进。独立模拟 Pico Worker 完成清洗和准备后，通过平台及 Z 新鲜查询执行来源定位至 valve，并完整重放。来源库存、预算、确认量及液路须保持原值。

私存验证覆盖伪造父进度或来源依赖、合法哈希伪造重放及恢复拒绝。故障验证覆盖预留同步前零发送、同步失败和 UNKNOWN 终态。陈旧依赖、错误来源与预算、未知或非空针筒须阻止推进。回归原清洗、加水定位和准备提交。

运行 npm run typecheck、npm run generate 和 npm run lint。关键测试使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
