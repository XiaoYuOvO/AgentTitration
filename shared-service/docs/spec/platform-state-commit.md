# 平台与三轴状态、能力投影

## 范围与契约

[设备状态提交](<device-state-commit.md>)接入 STATE X、Y、Z、STATE PLATFORM 及对应成功 CAPS。原始运动仍由[模拟 XY](<simulated-xy.md>)与[模拟 Z](<simulated-z.md>)执行。本片从已保存查询形成状态，不结算运动和液量。

observe 的资源增加 X、Y、Z、PLATFORM。ResourceState 接收三轴，CAPS 接收三轴及平台。平台查询采用既有 terminal/STATE，要求 OK、N、SW 和完整平台载荷。公共查询结果导出平台专用结果 Schema，其他 STATE 结果继续沿用原观测。

提交仍引用单个已刷盘事实，只替换一个设备。输入固定并冻结，出队和重放从私存设备与事实重算。意图、登记、观测必须属于同一实例、通信代次、操作和请求，且按日志顺序递增。有在途任务单元时，管理状态提交继续拒绝。

## 三轴明细

三轴 STATE 沿用[三泵物理值规则](<pump-state-commit.md#状态契约>)。每次只更新目标资源和协议状态版本。资源版本、协议状态版本均不得退后。参考、估计位置、板计数与停止候选分别维护。

明细查询不含平台版本，platform_version 保留最后已提交的汇总值。准备动作时先读取平台汇总，再取得三轴明细，并由后续执行入口复核依赖。单次查询只证明所报告字段，不把不同查询当成硬件原子快照。

## 平台汇总

平台查询要求当前连接已同步，协议状态版本与平台版本均不得退后。提交保存新平台版本及协议状态版本。三轴参考使用 board_reported，估计位置使用 command_derived。缺失参考或位置转为 unknown，保留原已知值或已有候选。

平台版本变化或首次建立时，三轴 resource_version 清为空。board_position 与 stopped 转为 unknown，原依据保留为 candidate，原因使用 evidence_invalidated。counter_source 转为 UNKNOWN。汇总没有这些明细，不能从新位置或空闲推断出来。

平台版本未变时，三轴资源版本、板计数、计数来源及停止依据保持原值。参考和位置仍采用本次事实。z_safe 只保存在原始查询事实中，不另建物理值或停止依据。

平台查询不更新 mode、armed、能力、液路、泵状态或未决影响。SYSTEM 查询继续提供控制状态。任务和库存保持原值，查询不解除未知影响或人工核对门禁。

## 能力与兼容

三轴及平台 CAPS 沿用[能力投影](<pump-state-commit.md#能力契约>)的成功结果、页链和数值检查。verified=true 更新目标 can_move 的 board_reported 依据；verified=false 转为未知候选。位置、参考及停止保持原值。

平台能力只表示当前配置支持定位。实际 MXY 仍复核三轴参考、安全高度和版本。原 UV、三泵、HALT、阀及管理针筒的 observe 替换值保持原规则，固定旧日志继续按完整实体重放。

## 代码与验证

公共契约位于 contracts/src/device-state-commit.ts。应用层使用具体资源类及静态完整投影表，平台 STATE 使用独立终态投影类。持久化继续复用原事实匹配和原子发布。

关键验证覆盖三轴定向更新与能力、平台版本推进后的明细候选、同版保留和汇总未知值。错误查询资源、页、实例、顺序和过期版本必须拒绝。同步前不可见，同步失败保持原值，完整重放恢复相同设备。

真实文件 Worker 与模拟 Pico 先提交 SYSTEM、平台、三轴明细及能力，再执行 XY/Z 并重新查询。UNKNOWN 后只由新查询更新对应字段。完整链重读、库存与液路保留及初始日志原字节均需核对。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试使用 Vitest forks、单 Worker、8 GiB 堆上限。每项功能最多 3 轮关键验证，方案与代码分别提交。
