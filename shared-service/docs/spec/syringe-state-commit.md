# 管理针筒运动结果投影

## 范围

管理 PMOVE SYRINGE 的成功及 UNKNOWN 结果可通过[设备状态提交](<device-state-commit.md>)发布当前运动依据。该路径不计算取排液体积，不改变来源库存或任务预算。动作内取排液仍需按显式去向结算，规则见[液路状态](<liquid-path-state.md>)。

observe 操作的 PMOVE 投影只对应 SYRINGE。WATER、UV 和 PAR 继续保存原始事实，保持各自业务入口。已有在途任务单元时仍拒绝管理状态提交。

## 结果与意图

M1 导出 PMOVE 结果 Schema。状态证据只接受 OK 或 UNKNOWN。OK 要求 SW 或 BOARD 依据，sent_steps 和 board_delta 均等于 requested_steps。0 步使用 N，非 0 步使用 F。UNKNOWN 要求 U。

意图、登记和结果均须刷盘，并保持同一实例、通信代次、操作及请求编号。意图必须指定 SYRINGE，位移等于结果请求量。意图的泵版本等于当前针筒资源版本，阀版本等于当前已知阀输出的版本。结果资源版本严格大于请求版本及当前资源版本。

原状态与管理终态继续使用静态投影表。命令匹配取得本次私存设备值，其他投影沿用原匹配规则。出队与重放均从私存状态重算整个设备替换，旧意图不能对新状态套用相对位移。

## 成功投影

每次提交只替换一个已有设备。存储版本和 device_state_version 各增加 1，针筒资源版本采用终态版本。当前已知位置按完整带符号位移累加，未知位置保持未知候选。当前已知板计数按确认增量累加。

位置采用 command_derived。BOARD 结果且当前计数来源为 ENCODER 时，板计数采用 board_reported；其他情况采用 command_derived。成功有限运动建立 command_derived 的 stopped=true。参考保持原依据，不从运动结果建立新参考。

非零运动使 syringe_contents 转为 unknown，原已知内容作为 candidate 保留。液路版本增加 1，skip_basis 清空，invalidated_by 使用 external_operation 并关联原操作和终态。last_source、last_completed_action 和阀输出保持原事实。0 步完整结果保留整个液路原值。

## UNKNOWN 投影

UNKNOWN 更新终态资源版本，并使针筒参考、位置、板计数和停止依据转为 unknown。原已知值保留为 candidate，原因使用 operation_unknown。运动许可关闭，模式为 FAULT；本次操作加入设备 unresolved_effects。

液路内容转为 unknown，版本增加 1，清除跳过依据并记录 operation_unknown。历史量保持原值或未知，库存和任务仍保持原值。后续停止事实不能清除该未知影响。

PMOVE 终态没有全局协议版本，protocol_state_version 保持原值。其他资源、能力和通信身份保持原值。未知结果后的当前控制状态仍可经新鲜 SYSTEM 查询核对。

## 原子性与验证

状态替换在 append 和 sync 成功后发布。同步失败保留原设备。去重、版本、事实绑定和整链重放沿用原提交规则。

关键验证覆盖已知非空内容失效、两方向位置累计及 0 步保留内容。旧泵或阀意图必须拒绝。UNKNOWN 候选及未知影响保留需验证。错误结果头与不完整成功计量不能构造。固定旧 UV/HALT 记录继续比较完整实体。

真实文件 Worker 与模拟 Pico 验证管理针筒往返、零步和 UNKNOWN 的显式投影。完整发布链重读结果相同，原初始化日志保留原字节。原 UV 与双泵路径继续回归。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件运行 forks、单 Worker 和 8 GiB 堆上限。方案与代码分开提交，每项功能最多 3 轮关键验证。
