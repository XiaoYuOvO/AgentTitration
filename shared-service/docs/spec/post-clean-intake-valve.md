# 添加后置清洗首次取液阀

## 范围

[后置废液位定位](<post-clean-position.md>)完成下针后，清洗处于 IntakeValve。本入口使用固定后置阀参数，通过原阀两实体流程切换取液输出，成功后进入 PostClean/aspirate。[后置取液与等待](<post-clean-intake-pump.md>)承接 Aspirate，[后置排液阀](<post-clean-dispense-valve.md>)承接到期等待。[循环交接](<post-clean-cycle.md>)承接双泵后的后续取液。末次抬针后交给[父动作收尾](<add-completion.md>)。

## 当前前提

CleanValveContext.createPost 通过 PostCleanContext.createIntake 复核首次已送满添加批次、动作身份和合法循环下标。清洗阶段须为 IntakeValve。次数及废液位须匹配固定动作和后置策略。

唯一添加预算须匹配固定请求量和 SYRINGE 标定。used_steps 等于已送总量，reserved_steps 为 0。第 1 次保留原药品来源，后续循环保留[循环交接](<post-clean-cycle.md>)捕获的固定清洗液来源、批次、版本及库存身份。父子在途、任务 inflight_unit 和暂停为空，取消意图为 false。

针筒内容须已知且精确为空。完整依赖须匹配当前设备，来源依赖保留本次循环的捕获依据。设备须同步、空闲、运动许可及阀能力有效，无未决影响。阀版本须已知。

XYZ 须具有有效参考、已知位置及确认停止依据。位置须等于固定后置废液位及下针深度。输出取 actions.post_clean.intake_us，稳定时长取该策略的 valve_settle_ms。

## 共用阀装配

原 CleanValveContext 保留前置阶段表及 create 入口。后置取液和[后置排液](<post-clean-dispense-valve.md>)使用各自专用入口。PostClean 工厂按完整 CleanStage 静态表选择具体类，共用就绪和废液位检查。每个入口核对本阶段的参数及来源依赖。

CleanValveReservation.createPost 使用原单元、两实体预留和成功结算装配。预留保持 IntakeValve，设置两级在途和 inflight_unit，阀输出及液路退为未知候选。空针筒、库存、已用预算及原来源身份保持原值。

完整成功仍要求原命令匹配的 OK、F、OUTPUT 终态。输出、递增阀版本和稳定时长按原规则核对。结算从原阀前基值恢复液路，清除在途，刷新完整依赖，并推进 Aspirate。父阶段、已送量、预算和库存保持原值。

## 发送、私存与重放

原阀工厂在 AddStage.PostClean 装配专用类。PostCleanIntakeValveExecutor 浅继承 ValveExecutor，独立作用域限定 PostClean/IntakeValve，绑定当前任务版本、动作及清洗节点。前置入口和后置定位入口拒绝该阀请求。错误阶段、零次后清洗、旧身份普通拒绝，实例保持可用。

预留刷盘后，原发送边界复核存储代次、当前实体、许可及通信代次，再发送 VALVE。原登记和终态刷盘后提交成功结算。

私存从当前实体调用同一工厂重算预留，从原 valve_before 和原事实重算结算。原 valve 操作及日志 Schema 保持原格式。重放复用该工厂及事实关联规则。

UNKNOWN 或结算同步失败保留原阀预留及已用预算。正式恢复中断任务，保留两级在途和未决影响，旧成功结算拒绝。

## 验证

候选使用区别于前置与普通取液阀的后置输出和稳定时长。核对固定废液位、预留降级、两级在途、完整成功、预算和药品来源原值。错误预算、次数、阶段和非空针筒拒绝。错误位置、停止、运动许可或依赖阻止准备。错误输出、旧阀版本、稳定时间不足及 UNKNOWN 阻止成功结算。

独立模拟 Worker 串联添加排液、安全抬针、批次收尾和后置定位，再执行取液阀。核对实际输出、Aspirate、空针筒及完整重放。验证旧请求、前置入口和已完成阀阶段普通拒绝。预留及结算的预算、来源和下一阶段篡改须在私存及合法哈希重放中拒绝。故障覆盖同步前零发送、同步失败、UNKNOWN 和恢复后旧成功结算拒绝。

回归原前置取排液阀、阀提交和后置定位。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证。方案与代码分别提交。
