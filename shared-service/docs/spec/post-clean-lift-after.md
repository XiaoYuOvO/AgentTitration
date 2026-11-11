# 添加后置清洗末次抬针

## 范围

[后置双泵](<post-clean-parallel-pump.md>)完整成功后，本入口将 Z 抬至安全高度 0，并进入清洗 Done。父添加保持 PostClean 和未完成，已送量、预算及库存保持原值。

本入口限定 cycle_index+1 等于固定 cycle_count 的后置末次循环。中间循环通过[循环交接](<post-clean-cycle.md>)继续液路，全部完成后才抬针。Done 交给[父动作收尾](<add-completion.md>)。

## 当前依据

PostCleanContext.createLiftAfter 共用固定添加身份、全量和唯一已用预算检查，限定 LiftAfter 和空期限。来源依赖须匹配固定 syringe_clean 及 water_pump，按库存身份去重。来源、批次、来源版本及库存身份有效，库存版本沿用原捕获值。

PostCleanLiftAfterContext 浅继承 CleanPositionContext，通过专用入口选择后置上下文。完整依赖使用 parallelPumpDependencyVersions，保留 WATER 资源及两种来源依据。原初始后置定位和前置定位范围保持原值。

末次抬针复用原 LiftAfterHandler，要求已知空针筒、两泵已知位置及确认停止，无未决影响。内容或泵状态未知返回锁定 DeviceUnknown，非空或已知未停止返回 PreconditionFailed。设备就绪、参考、行程及版本继续遵守原运动核心。

## 运动及纯进度

Z 非零时生成 MZ 到 0，零位移且停止已确认时生成 position_advance。零位移但停止未知时沿用原 MZ0。MZ 完整终态提供递增 Z 版本，结算按原依据刷新完整依赖。

CleanPositionReservation.createPostLift 共用原单元、两实体预留和原成功事实。预留保持 LiftAfter，设置两级在途，Z 物理依据退为未知候选。完整成功后清除在途并进入 Done，保留后置来源和 WATER 版本。

零位移通过 preparePostCleanLiftAdvance 构造单任务候选，当前物理条件由私存重算。设备、两泵内容、液路及库存保持原值。

## 工厂与发送

PostClean 父定位工厂使用完整 CleanStage 静态表。初始 4 个定位阶段使用原工厂，LiftAfter 使用后置抬针工厂，其他阶段保持未支持。后置抬针工厂提供运动及纯进度入口，查询保持未支持。

PostCleanLiftAfterExecutor 浅继承 PositionExecutor，独立作用域限定 PostClean/LiftAfter 和当前任务身份。原后置初始定位、查询及前置定位入口拒绝该阶段。Done 不能通过原前置完成处理器交接到 Source。

原预留刷盘门禁、意图、登记及终态保存继续使用。私存预留和原基值结算从同一工厂重建，完整重放沿用原日志格式。同步失败保留原发布状态，UNKNOWN 保留原预留和未知 Z。正式恢复中断任务并拒绝旧成功结算。

## 验证

纯候选承接后置双泵完整成功。验证共用及独立来源、MZ 到 0、空内容及预算原值。零位移和未知 Z 停止分别验证 advance 和 MZ0。中间循环、来源失配或 WATER 旧版本阻止准备。

独立 Worker 在初始化前固定后置次数为 1，串联后置定位、取排液、原期限等待和双泵，再执行末次抬针。核对完整重放及原来源版本。预留和结算中的预算、来源、WATER 依赖及下一阶段篡改须在私存和合法哈希重放中拒绝。

故障覆盖预留同步前零发送、两阶段同步失败、UNKNOWN 及恢复后旧结算拒绝。回归原前置末次抬针、后置初始定位、后置双泵及定位提交。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`，Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。方案与代码分别提交。验证轮数遵守[项目工作约定](<../../../AGENTS.md#功能交付与验证>)及本功能的用户授权。
