# 独立清洗首次取液与原期限保存

## 范围

[首次取液阀](<standalone-clean-intake-valve.md>)成功后，独立清洗在首次循环的 Aspirate 使用 standalone_clean.aspirate 参数取液。任务、设备和固定清洗液库存经原三实体提交同时发布，完整成功进入 Settle 并保存原截止时间。[原期限等待](<standalone-clean-wait.md>)到期后进入 DispenseValve；后续排液、循环及服务受理由后续增量装配。

## 受控上下文

StandaloneCleanIntakePumpContext 通过 StandaloneCleanContext 复核独立父身份、运行状态、策略及循环次数，限定 cycle_index 为 0、阶段 Aspirate 且期限为空。机械、空针筒、阀路、废液位、容量和库存准备统一使用[清洗取液共用准备](<clean-intake-preparation.md>)，来源依赖初始为空。

命令取独立策略脉冲及速度，并乘以 SYRINGE 资源方向。名义体积按固定标定精确计算。syringe_clean 来源须有效、为固定来源，库存唯一、已知、批次匹配且无未决影响。可用余额须覆盖本次名义量及原占用。

## 三实体预留与结算

StandaloneCleanIntakePumpReservation 绑定独立父节点，单元采用 task/aspirate 成员及 syringe 目的地，捕获来源、批次和标定。下一进度保存 Settle，期限预告为空。预留保持 Aspirate，仅设置单层 pending_unit_id 和 inflight_unit，针筒运动及内容退为未知候选，来源库存增加本次占用。

结算核对当前三实体等于原预留，通过 projectSyringeSuccess 校验原 PMOVE SYRINGE 完整成功。针筒内容采用精确名义量及清洗来源，last_source 更新到清洗液，清空 skip_basis，记录 SourceChanged 原事件，last_completed_action 保持原值。库存扣减名义量并释放本次占用，其他占用保留。

成功清除在途，父节点下标增加 1，刷新当前设备及库存依赖。deadline_at 由结算 now_ms 加独立 before_dispense_wait_ms 生成并保存，重放采用原结算时间。位置资源、动作次数、循环下标及预算保持原值。

## 工厂、派发与恢复

IntakePumpAction 增加 Clean。静态取液工厂为 Clean 装配专用预留类；StandaloneCleanIntakePumpExecutor 通过具体固定范围复用 IntakePumpExecutor，核对任务版本、动作 UUID、下标和独立节点，库存选择固定 syringe_clean。专用上下文错误映射为 invalid_state。

私存匹配从当前任务、设备和库存重算预留，从原基值及已刷盘事实重算结算。预留刷盘后才派发，登记及终态保存后结算。公共日志 Schema 与原接口保持原格式。

UNKNOWN 或同步失败保留原预留和库存占用。正式恢复中断任务，保留在途及来源未决影响，拒绝旧结算。完整重放保存原截止时间、内容、来源和精确库存。

## 验证

测试采用区别于前后置的独立取液脉冲、速度和等待时长。实际 AT1 与独立模拟 Pico Worker 从定位及切阀进入取液，验证单层在途、精确库存、Settle、原期限及完整重放。关键故障覆盖私存拒绝内容或期限篡改、预留同步前零发送、同步失败、UNKNOWN 和未结算恢复。回归原清洗取液派发及三实体提交。

运行类型检查、构建及 Schema 生成、lint，按文件运行关键测试。本增量从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
