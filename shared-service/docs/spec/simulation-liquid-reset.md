# 新模拟会话的液路重置声明

## 目的与归属

宿主创建新的模拟 Pico 后，需要显式声明新虚拟针筒为空。[普通状态查询](<device-state-commit.md>)和 REF 只证明通信、参考或计数。空针筒声明使用独立业务事件 simulation_liquid_reset，供后续运行会话准备调用。

PhysicalBasis.SimulationDeclared 的值为 simulation_declared，表示宿主对模拟初始条件的声明。已确认模拟空针筒使用该依据，hardware_verified 保持 false。库存及已有任务保持原值，旧日志继续保留。

声明的候选、刷盘、重放和恢复交接遵守本规格。[正式运行会话](<runtime-water-service.md>)在 XYZ、针筒及阀准备后提交声明，再开放单加水。

## 前提与候选

入口接收当前模拟设备、全部库存、未结束任务 ID，以及提交、声明事件、操作、本次服务实例和通信代次 UUID。输入复制并冻结，当前设备及库存结构须有效。

声明要求以下前提：

- 设备为 mock、simulated，通信已同步，代次匹配，模式为 idle 且已许可。
- 针筒能力、MANUAL 参考、位置 0 和停止状态均已知，针筒及阀版本已知，阀输出已知。
- 设备没有未决影响，全部库存无占用和未决影响，未结束任务 ID 为空。
- 当前设备、主机设备状态及液路版本可安全递增。

候选只替换已有设备。设备存储、device_state_version 及液路版本各加 1。针筒内容为精确 0 纳升，source_id、batch_id 为空，依据为 simulation_declared，证据只引用本次声明事件 UUID。

液路整体为 known。阀输出、阀版本、全部运动资源、能力、通信和许可保持原值。last_source、last_completed_action 和 skip_basis 清空，invalidated_by 关联本次声明及 external_operation。原未知候选由明确的新模拟初始条件替换。

## 契约及发布

SimulationLiquidResetDraft 与记录使用闭合 Schema。payload 固定 reset_liquid_path、mock=true，并保存 device_id、service_instance_id、communication_generation 和 reset_event_id。correlation 只含 operation_id 和 communication_generation，input_event_ids 与 settlement_keys 为空，changes 固定一个已有设备替换。

写入器从私存读取设备、全部库存及未结束任务，重算完整草稿并逐项比较。payload 与关联的代次须一致，记录头实例须等于声明实例。原生事实仍保存在各自记录中，重置声明不生成 Pico 终态。

声明事件 UUID 作为实际日志 event_id，内容证据、payload 与记录头保持同一身份。前驱按写入队列实际边界生成。同步成功后才发布新设备和已重置代次索引，同内容重试返回原回执。

同一设备和通信代次只允许一次声明。索引从日志重建，并在状态 fork 与恢复交接中深复制。新的提交 UUID 不能绕过该门禁。新通信代次可在满足全部前提后声明新的虚拟针筒。

## 故障与验证

同步失败保留旧设备及库存，并沿用原存储冻结规则。排队期间设备、任务或库存变化时，私存重算拒绝旧候选。恢复继续使物理依据退为未知候选，声明不解除旧任务或库存的未决占用。

关键测试覆盖精确空内容、刷盘前不可见、同步失败、同内容去重和同代次拒绝重置。完整重放核对设备与库存，并验证 fork 后保留代次门禁。设备内容篡改、错误实例或代次、伪造实际事件 UUID 及合法哈希的重复重置须拒绝。

纯候选与私存复核分别验证任务、库存占用和运动前提。原设备状态、恢复交接、加水及单 UV 路径继续回归。验证使用 npm run typecheck、npm run generate 和 npm run lint；关键测试按文件串行执行 Vitest forks，单 Worker，显式传入 8 GiB 堆上限。同一功能最多 3 轮，方案与代码分别提交。
