# 三泵状态与能力投影

## 范围与兼容

[设备状态提交](<device-state-commit.md>)接入 SYRINGE、WATER 和 UV 的 STATE 与成功 CAPS 观测。针筒的参考、位置和能力可由已刷盘事实建立，供后续液体动作使用。

原 UV 投影的替换值保持原规则，旧日志继续按同一结果重放。observe 的 HALT 保留 UV 范围，[三泵停止确认](<pump-stop-commit.md>)使用独立操作建立停止依据。独立服务继续开放等待与单 UV。

## 状态契约

三泵投影使用 SYRINGE、WATER、UV 的 ResourceState 和成功 CAPS 终态。DeviceStatePayload.resource 使用本次观测资源。单设备替换及单事实引用保持原规则。三轴和平台采用[平台状态投影](<platform-state-commit.md>)，共用查询与能力的闭合契约。

STATE 提交要求同一同步连接。发送意图必须查询本次资源。协议状态版本及该泵资源版本不得退后。3 类泵按同一规则更新：

- reference 使用 board_reported，缺失或 UNKNOWN 转为未知候选。
- estimated_steps 使用 command_derived。
- COMMAND 板计数使用 command_derived，ENCODER 使用 board_reported，UNKNOWN 保持未知。
- busy=true 确认 stopped=false。busy=false 且资源版本未变时保留原停止依据；版本变化则退为未知候选。

每次状态提交只更新本次泵资源及协议版本。查询不能由空闲推断停止，也不能由针筒位置为 0 推断内容为空。其他资源、能力与液路保持原值。

## 能力契约

CAPS 只更新 payload.resource 对应的泵能力。意图页与结果页必须相同。结果要求 OK、N、SW，页链前进或结束。已验证能力要求 STEP 和完整有效数值边界，沿用当前 UV 的校验规则。

verified=true 保存 can_move 的 board_reported 依据。verified=false 使该泵旧能力退为候选。其他能力、停止、参考与液路保持原值。

## 模型与事实

[状态构造](<../../src/application/device/prepare-device-state.ts>)采用冻结的完整泵投影表。SYRINGE、WATER、UV 使用具体类，共用状态与能力规则。终态资源标识由具体结果选择。类型与具体载荷保持关联。

实例、通信代次、操作身份和请求编号继续从私存事实匹配。意图、登记、观测按日志顺序递增。出队及重放从当前实体重算完整替换。已有在途任务单元时仍拒绝状态提交。

## 验证

关键验证覆盖 3 类泵的定向更新、数值依据及停止候选。SYRINGE/WATER 的能力成立与失效分别验证，资源或查询页不匹配时拒绝。同步前不可见、同步失败保留旧值和旧 UV 记录重放继续回归。

真实文件 Worker 与模拟 Pico 验证针筒往返后显式提交 STATE SYRINGE、CAPS、STATE WATER 和 CAPS。针筒位置与能力已知时，液体内容仍保持原依据。完整链重读和原始日志字节继续核对。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试按文件执行单 Worker、forks 和 8 GiB 堆上限。方案先单独提交，每个功能最多 3 轮关键验证。
