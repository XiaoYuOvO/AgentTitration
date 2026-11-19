# 添加后置清洗首次取液与原期限等待

## 范围

[后置取液阀](<post-clean-intake-valve.md>)成功进入 Aspirate 后，本入口按固定后置清洗量取液。原三实体提交同步发布任务、设备和清洗液库存，成功进入 Settle，并保存原截止时间。等待到期后，只更新任务至 PostClean/dispense_valve。

本入口支持首次已送满添加批次的各次后置循环。[循环交接](<post-clean-cycle.md>)准备后续取液，[后置排液阀](<post-clean-dispense-valve.md>)承接到期等待。末次抬针后交给[父动作收尾](<add-completion.md>)。

## 受控上下文

取液前使用 PostCleanContext.createIntake。入口复核固定添加身份、已送总量及唯一标定预算。used_steps 等于已送量，reserved_steps 为 0，传输进度为空。循环下标须在固定次数内，废液位匹配后置策略。第 1 次捕获原药品来源，后续捕获固定清洗液来源和当前库存版本，期限为空。

取液后使用 PostCleanContext.createFilled。该入口复用父身份、全量、预算、合法循环及废液位校验，只接受 Settle 及非空截止时间。来源依赖恰好匹配固定 syringe_clean 来源、批次、版本和库存身份。

## 独立后置取液量

CleanIntakePumpContext.createPost 通过取液前上下文核对 Aspirate、已知空针筒、已知液路及完整依赖。设备须同步、空闲、许可有效且无未决影响。针筒参考、停止、能力、位置及资源版本须有效。XYZ 须已参考并停止在后置废液位及下针深度。

阀输出须等于 post_clean.intake_us，阀版本须已知。命令使用 post_clean.aspirate.delta_steps 和 speed_raw，位移乘以资源方向。单段、行程、速度及超时沿用原边界。名义量按 SYRINGE 标定精确计算，并检查针筒容量。

固定 syringe_clean 来源须有效，类型为 Fixed。来源库存须唯一、已知、批次匹配且无未决影响。可用余额须覆盖本次名义量和已有预留。药品库存及添加预算保持原值。

## 原三实体提交与来源切换

CleanIntakePumpReservation.createPost 复用原单元、预留和成功结算。预留捕获清洗液库存版本，完整依赖改为清洗液来源。预留保持 Aspirate，设置两级在途和 inflight_unit。针筒运动状态及内容退为未知候选，库存增加本次清洗液占用。

完整成功仍使用原预留、实例、通信代次、Pico 编号及 PMOVE SYRINGE 终态。结算扣减清洗液库存并释放本次占用，确认精确内容和来源。last_source 改为本次清洗液，清空 skip_basis，并保存 SourceChanged 原事件。last_completed_action 保持原值。

[成功结算](<clean-intake-pump-commit.md#重算与原子发布>)清除在途，保存 Settle 和当前管理状态。原 deadline_at 由结算 now_ms 加 post_clean.before_dispense_wait_ms 生成。单元预告的下一进度不提前生成截止时间。已送量、添加预算和药品库存保持原值。

原取液工厂为 PostClean 装配专用类，前置 create 及前置配置保持原值。PostCleanIntakePumpExecutor 浅继承原取液发送器，独立作用域限定 PostClean/Aspirate。库存选择固定 syringe_clean。准备前提错误普通拒绝。

## 原期限等待

preparePostCleanWait 使用取液后上下文，核对已知清洗液内容与固定后置名义量。当前设备和清洗液库存须与完整捕获依赖匹配，无未决影响。本次时间须为有效整数毫秒。

未到期时，返回原期限及剩余时间。到期时保留预算、已送量、库存和设备，只增加父节点及任务版本，清空期限并进入 DispenseValve。

原前置等待入口继续限定前置清洗。PostCleanWaitExecutor 浅继承原等待执行器，通过受控决策方法调用后置候选。等待工厂按完整 AddStage 静态表选择前置、后置或未支持类。私存和重放从当前实体调用该工厂重算完整候选。

等待沿用 clean_wait 操作和原闭合日志格式。重放使用原记录 now_ms 及原 deadline_at，不能按重放时间重建期限。旧身份或失效依赖拒绝，提交同步失败保留原状态。

## 故障与验证

UNKNOWN 或结算同步失败保留取液预留、两级在途及清洗液库存占用。正式恢复中断任务，保留库存占用和未决影响，旧成功结算或等待候选拒绝。

候选使用区别于前置配置的后置脉冲、速度和等待时长。核对精确库存、来源切换、保存期限及添加预算原值。错误阀输出、位置、内容、库存不足或旧依赖阻止准备，完整成功及原实体匹配继续核对。

独立模拟 Worker 从实际后置阀进入取液和等待。验证到期前不写入、精确到期推进、零发送及完整重放。取液预留、结算和等待的预算、来源、内容或期限篡改须经私存和合法哈希重放拒绝。故障覆盖同步前零发送、同步失败、UNKNOWN 和恢复后旧候选拒绝。

回归原前置取液、等待、库存三实体提交及后置取液阀。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证。方案与代码分别提交。
