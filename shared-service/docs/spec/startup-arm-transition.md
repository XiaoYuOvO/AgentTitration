# 启动ARM任务预留与成功结算候选

## 范围

本模块为[启动检查](<startup-inspection.md>)增加显式ARM执行节点的纯候选。预留将任务开始、在途单元和许可未知同时表达；结算以同源成功事实恢复设备许可并回到规范Inspect，再由原[检查提交](<startup-inspection-commit.md>)完成或暂停。[ARM业务提交](<startup-arm-commit.md>)负责闭合草稿、私存重算及刷盘发布，[端口执行](<startup-arm-executor.md>)负责实际派发；本模块保持纯候选职责。正式Start服务按后续增量接入，正式服务保持七类能力。

## 共享任务捕获

新增application/tasks/startup-task-context.ts，提取原检查提交的时间、Accepted/Running及规范Inspect捕获，保持原语义。StartupTaskContext.create(input,parent_node_id,fixed?)提供固定定义、原任务、候选Running、规范progress和ISO时间；对象及数据冻结。保留首Start、下标0、零已用/预留预算及无暂停/取消/在途/结束约束，Accepted为空进度且未开始，Running已有开始时间且进度为空或规范Inspect。旧检查提交改用同一捕获。

该模块提供nextStartupVersion及startupTaskTimestamp供同职责候选复用，安全整数、时间及原固定定义错误继续使用StartupInspectionError.InvalidInput。

## ARM预留

新增application/tasks/startup-arm-transition.ts，定义StartupArmErrorCode.InvalidState、InvalidIdentity、PreconditionFailed、InvalidFact及错误类；StartupArmInput为task/device/now_ms加parent_node_id、arm_node_id及execution_identity(unit_id,operation_id)。StartupArmReservation.create(input,fixed?)仅从受控共享任务和有效设备生成冻结对象。

设备要求实体身份正确、本次Synced且通信代次/正协议版本存在、Unarmed、armed可信false、无未决影响。ARM自身不要求所有资源已有参考，遵守[操作矩阵](<../../../docs/spec/at1-control.md#操作允许矩阵>)。能力、位置、停止及内容由后续检查与操作复核。

unit为DeviceUnit，command固定Arm；state_version取当前设备，profile_version取固定快照。node_id为arm_node_id，plan_revision固定；依赖仅保存当前device_state_version，其余空。member_effects单成员Task/None、0步、无去向并保持液路；resources固定SYSTEM。unit.next_progress保留规范Inspect。

reservation为StartupArmTransition：phase=Reserve、action_result=null、input_event_ids为空、结算键为singleMemberSettlementKey(operation_id,Reserve)，changes严格Task后Device。任务候选Running并保存开始时间、stage=Arm、pending_unit_id及完整unit；原预算保持。设备armed转Unknown，保留原false候选、reason=OperationUnknown、本次设备版本；mode及protocol_state_version转null，其余状态保持。任务及设备存储版本、task_version、progress_seq和device_state_version分别增加1。

## 成功结算

settle(current,binding,saved,commit_id)只接受与预留替换逐值相等的当前任务和设备及不早于其更新时间的时间。binding为operation/unit/service_instance/communication_generation/Pico编号；saved包含SavedDeviceFact与DurableReceipt。receipt的event_id须等于事实，操作、实例、同源及观察代次、编号须与本单元及绑定相同。

事实须通过原DeviceStateEvidence闭合ARM成功证据及原deviceStateCommandMatches核对。以预留前设备为物理基线、当前设备版本为提交基线，复用[ARM许可投影](<arm-state-commit.md>)；当前预留未知状态不被误当作可信false。返回Settle两实体候选，单事实引用和对应结算键，任务清除inflight并恢复规范Inspect，原开始时间及预算保持；设备保存实际成功许可。ARM节点自身不增加资源/板参考计数，原检查按当前设备重新计算。

失败、UNKNOWN、错身份、错当前状态或旧事实拒绝结算，预留对象和输入保持原值；不在纯函数中改写失败任务或释放未知许可。

## 文件与验证

先单独提交本规格、检查共享捕获说明及导航，再新增两个生产文件并修改旧检查候选，测试新增startup-arm-transition fixture与application测试。覆盖Accepted原子开始、Running复用、准确ARM参数/显式节点/双实体未知候选、成功结算后原检查就绪、非许可状态及缺参考保持、预算与非空/未知液路不变、关键事实/版本/阶段/时间拒绝、失败及引用隔离。测试为纯候选，不声称已通过私存或真实Native发布链。

执行npm run typecheck、npm run generate、npm run lint；逐文件回归新测试、原检查应用/持久化、ARM投影及原纯检查，命令采用node --max-old-space-size=8192 node_modules/vitest/vitest.mjs run <测试路径> --pool=forks --maxWorkers=1 --execArgv=--max-old-space-size=8192。同功能最多3轮，代码与方案分开提交，保留旧数据；全部M1-G2验收通过后暂停人工审查。
