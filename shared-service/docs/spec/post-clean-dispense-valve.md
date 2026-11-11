# 添加后置清洗首次排液阀

## 范围

[后置原期限等待](<post-clean-intake-pump.md>)进入 PostClean/DispenseValve 后，本入口切换固定后置排液输出。完整成功进入 ParallelDispense，由[后置双泵](<post-clean-parallel-pump.md>)承接。范围覆盖首次已送满添加批次的各次合法后置循环，循环规则见[循环交接](<post-clean-cycle.md>)。

## 已填充上下文

PostCleanContext.createDispenseValve 共用固定任务、父子身份及已送总量校验。唯一添加预算须匹配固定请求量和 SYRINGE 标定，used_steps 等于已送量，reserved_steps 为 0。当前清洗须为 DispenseValve，原期限及两级在途为空。

本入口与 createFilled 共用清洗液来源检查。捕获依赖须恰好匹配固定 syringe_clean 的来源、批次、来源版本及库存身份。库存版本保留原捕获值，阀操作不读写库存。createFilled 继续只接受 Settle 及非空期限，原 create 继续核对药品来源及空期限。

清洗液内容检查使用中立精确量函数。原前置函数继续选择固定前置取液量，后置阀和等待选择固定后置取液量。内容须已知，来源及批次须匹配，等价分数按交叉乘接受。

## 阀装配及阶段分派

CleanValveContext.createPostDispense 使用已填充排液阀上下文。完整设备依赖须匹配当前设备。设备须同步、空闲，运动许可及阀能力有效，无未决影响。XYZ 的参考、位置及停止依据须对应固定后置废液位和下针深度，阀版本须已知。

命令使用 post_clean.dispense_us 和 valve_settle_ms，携带当前阀版本。下一阶段固定为 ParallelDispense，清洗液来源依赖保持原值。

CleanValveReservation.createPostDispense 共用原阀单元、两实体预留及成功结算。原 PostClean 父工厂改用完整 CleanStage 静态表，取液阀和排液阀分别装配具体类。其他阶段保持未支持。前置阶段表及取液专用入口保持原范围。

预留保持 DispenseValve，设置两级 pending_unit_id 和 inflight_unit。阀输出及整体液路退为未知候选，针筒内容保持已知。完整成功从原阀前基值恢复液路，清除在途并进入 ParallelDispense。结算刷新设备依赖，保留来源及库存依赖。添加预算、已送量、针筒内容和库存保持原值。

## 发送、持久化和恢复

PostCleanDispenseValveExecutor 浅继承原 ValveExecutor，独立作用域限定 PostClean/DispenseValve。入口绑定当前任务版本、动作及清洗节点。等待未完成、旧身份及其他入口普通拒绝，实例保持可用。

原预留刷盘门禁、登记和终态保存流程继续使用。只有原命令匹配的 OK、F、OUTPUT 终态才能结算，输出、递增阀版本及稳定时长沿用原检查。

私存预留从当前实体重算，结算从原 valve_before 和原事实重建。完整重放采用相同静态工厂，沿用原 valve 日志格式。同步失败保留原发布状态，UNKNOWN 保留阀预留。正式恢复中断任务并保留未决影响，旧成功结算拒绝。

## 验证

纯候选从实际取液结算和到期等待构造。核对独立后置参数、完整来源依赖和精确清洗液量。未到期、错误阶段、预算、来源、内容或位置均须阻止准备。错误输出、旧阀版本、稳定时长不足及 UNKNOWN 阻止成功结算。

独立 Worker 验证实际添加后的完整后置流程。另在初始化前固定区别于前置及通用阀的后置配置，验证真实发送及完整重放。预留和结算中的预算、来源、内容及下一阶段篡改须在私存和合法哈希重放中拒绝。故障覆盖同步前零发送、两阶段同步失败、UNKNOWN 及恢复后旧结算拒绝。

回归原前置排液阀、取液阀、等待、阀提交及后置取液。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。关键测试按文件使用 Vitest forks、单 Worker 和 8 GiB 堆上限。同一功能最多 3 轮关键验证，方案与代码分别提交。
