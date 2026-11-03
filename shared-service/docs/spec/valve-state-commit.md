# 管理阀输出状态提交

## 范围

[模拟阀终态](<simulated-valve.md>)通过[设备状态提交](<device-state-commit.md>)更新液路的输出依据。该路径用于连接准备与管理操作。动作内阀切换仍随动作业务提交结算，已有在途任务单元时保持原提交门禁。

## 契约与匹配

M1 观测导出关联完整的 VALVE 终态 Schema。DeviceStateObservation 接收 OK、effect=F、basis=OUTPUT、applied_us 非空的阀终态。DeviceStatePayload 的资源增加 VALVE。其他提交字段及单事实引用保持原规则。

投影匹配同一实例、通信代次、operation_id 与请求编号。意图、登记、观测都已刷盘，且日志顺序递增。意图必须为 VALVE；applied_us 等于请求 pulse_width_us，结果阀版本大于请求版本，settle_elapsed_ms 不少于请求 settle_ms。

当前设备已绑定同一同步通信代次。结果阀版本必须严格大于当前液路阀版本；旧版本事实不能恢复当前输出依据。未知结果与拒绝事实仍可保存，但不能经该路径建立已知输出。

## 液路替换

成功提交同时增加设备存储版本、device_state_version 和 liquid_path.version。输出保存为 command_derived，引用该终态事件与新设备状态版本。阀版本保存终态 valve_version。

syringe_contents 保留原值及原依据。内容已知时，输出提交后液路整体为 known；内容未知时，整体仍为 unknown。阀输出不证明机械阀位，也不推断针筒为空。

管理阀切换清除 skip_basis。invalidated_by 保存本次 operation_id、日志 event_id 与 external_operation 原因。last_source 和 last_completed_action 保留原事实。液路 evidence_ids 合并本次事件，保持唯一。

阀终态没有全局协议状态版本，protocol_state_version 保持原值。通信、许可、资源位置、能力及未决影响保持原值。库存和任务保持原值。

## 实现与验证

[状态构造](<../../src/application/device/prepare-device-state.ts>)按终态操作选择具体投影类，资源标识也由具体投影类返回。公共状态上下文继续冻结输入。持久化层复用私存事实匹配与完整替换重算。

关键验证覆盖：

- 事实齐备时刷盘后发布，内容未知时只建立阀输出依据。
- 已知针筒内容保留，管理切换撤销跳过依据。
- 请求输出、稳定时长或版本不匹配时拒绝。
- 缺少登记、旧实例及同步失败保持原发布状态。
- 完整链重放恢复同一输出依据与液路版本。

真实文件 Worker 与模拟 Pico 在既有针筒往返后，显式提交新阀输出并完整重读。初始日志保留原字节，UV 执行路径继续回归。验证使用 npm run typecheck、npm run lint 和 npm run generate；关键测试按文件使用单 Worker、forks 和 8 GiB 堆上限。

方案先单独提交，再修改代码。每轮关键验证计数，同一功能最多 3 轮。
