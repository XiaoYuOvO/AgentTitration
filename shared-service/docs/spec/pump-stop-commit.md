# 三泵停止确认提交

## 范围

同一同步连接的成功无活动 HALT 可建立 SYRINGE、WATER、UV 的停止依据。两板均须 CONFIRMED。HALT 的协议行为沿用[停止契约](<idle-halt.md>)。

新提交采用 DeviceStateOperation.ConfirmPumpStop，值为 confirm_pump_stop，resource 为 SYSTEM。原 observe 操作保持原结果，包括 UV 范围的 HALT 投影。固定旧日志继续按原完整设备值重放。

## 输入与替换

DevicePumpStopPreparation 使用闭合 Schema，只接受成功无活动 HALT 证据。其结果必须满足 OK、F、BOARD，模式为 HOLD 或 FAULT，两板均为 CONFIRMED。目标仍为 0，目标操作、阶段及结果为空。

构造复用原 HALT 规则，核对同步连接和协议版本。每次提交只替换一个已有设备，存储版本和主机设备版本各增加 1。替换范围如下：

- protocol_state_version 和 mode 采用停止结果。
- armed=false，三泵 stopped=true，依据为 board_reported。
- 停止依据引用同一个已刷盘事件和本次主机版本。

资源版本、参考、位置、板计数、能力和液路保持原值。库存、旧任务及未决影响保持原值。停止成功不能恢复未知执行量，也不能解除任务锁定。

## 提交与兼容

DeviceStateCommit 的 payload 按 operation 保持判别关联。observe 保留当前资源范围，confirm_pump_stop 只允许 SYSTEM。记录 Schema 使用对应变体并沿用同一日志事件。

应用层使用冻结的完整操作处理器表选择具体构造类。持久化层按草稿 operation 重算提交。两个操作均核对实例、通信代次、操作身份和请求编号。发送意图须为 HALT 0，且请求版本小于终态版本。意图、登记、观测按日志顺序递增。已有在途任务单元时仍拒绝状态提交。

append 和 sync 成功后才发布。同步失败保留旧状态。重放复用同一操作构造与事实匹配，调用方夹带的其他资源变更被拒绝。

## 运行接入

RuntimeDeviceCommands 保留原调用默认值，显式投影参数可选择新操作。独立模拟服务的准备 HALT 选择 confirm_pump_stop。[正式运行会话](<runtime-water-service.md>)在参考之后取得三泵停止依据，再建立液路声明并开放单加水。

## 验证

关键验证覆盖三泵原子停止、原位置与液路保留、失败同步、事实及版本失配拒绝。非成功、非完整效果、非板依据和单板未确认均不能构造。固定旧 UV/HALT 字节重放保持完整实体相同。

真实文件 Worker 与模拟 Pico 验证新停止记录刷盘、显式 RECOVER 和完整链重读。真实 CLI 服务继续验证 UV 执行、重启恢复和在途退出。

验证使用 npm run typecheck、npm run lint 和 npm run generate。关键测试逐文件运行，使用 forks、单 Worker 和 8 GiB 堆上限。本功能最多 3 轮关键验证。方案先单独提交，再编码。
