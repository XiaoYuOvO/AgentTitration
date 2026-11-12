# 默认单循环清洗的末次抬针

## 范围

[双泵发送](<clean-parallel-pump-executor.md>)完整成功后，默认单循环清洗进入 lift_after。本功能复用[清洗定位](<clean-position.md>)、定位两实体提交及原发送入口，将 Z 抬至安全高度 0，再进入 clean_progress.done。

抬针结算后父添加仍为 PreClean，添加量、预算及任务动作下标保持原值。随后通过[父添加推进](<clean-parent-advance.md>)交接到 Source。末次抬针只接受 cycle_index+1 等于固定 cycle_count 的前置清洗，非末次按[循环交接](<pre-clean-cycle.md>)继续液路。

## 当前依据

末次抬针要求期限为空、针筒已知空及两泵位置和停止依据已知。两泵须已停止，设备不得有未决影响。未知内容或泵依据返回锁定的 device_unknown；非空或已知未停止返回 precondition_failed。

父依赖须匹配当前位置、平台、针筒、阀及液路，并保留 WATER 资源版本和清洗来源、WATER 来源的捕获依据。来源按固定绑定去重，来源、批次及来源版本须与固定快照相同，库存身份和版本沿用原捕获值。

共用 parallelPumpDependencyVersions 构造两泵和液路依赖，双泵候选与末次抬针共用该函数。共用改动先验证并单独提交。

## 定位及发布

CleanPositionContext 的静态阶段表增加 LiftAfterHandler，复用 PositionMotionContext 的 lift_after 运动。初始 inspect、lift、waste、lower 保持原依赖规则。

末次抬针的来源依据和 WATER 版本不得因运动适配而丢失。CleanPositionReservation 保存原上下文，完整成功投影后按原阶段刷新依赖。原私存匹配器和重放通过同一构造器重算。

Z 已在 0 且停止已确认时，只生成 position_advance。零位移但停止未知时生成 MZ0；非零位移生成 MZ。就绪、参考、范围、期限和版本继续遵守原运动核心。

运动预留设置两级在途，Z 物理值退为未知候选。只有原完整成功并刷盘后，才清空两级在途并进入 done。库存、两泵内容和液路元数据保持原值，父动作继续未完成。

## 验证

纯候选夹具承接完整双泵结算，核对 MZ 到 0、原来源依赖、完整成功、零位移推进及未知停止的 MZ0。关键拒绝覆盖两泵停止依据、非空内容、WATER 旧版本、来源依赖缺失或失配，以及非末次循环。

独立模拟 Pico Worker 串联取液、原期限等待、排液阀和双泵，再经原 CleanPositionExecutor 抬针。核对空针筒、库存与预算原值、done 子阶段及完整重放。保存或结算失败保留原预留，篡改清洗阶段或丢失来源依赖的草稿须被私存拒绝。

回归初始清洗定位、定位预留及双泵发送。执行 npm run typecheck、npm run generate 和 npm run lint，Vitest 按文件、单 Worker、8 GiB 堆上限运行。同一功能最多 3 轮关键验证，方案与代码分别提交。
