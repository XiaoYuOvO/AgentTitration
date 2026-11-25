# 设备事务与回执

## 预留与发送

设备命令依次经过业务预留、发送、事实记录和结算。`executeDurableTransaction` 先执行预留回调。写入器返回本次存储世代的刷盘回执或同一提交的已有回执后，执行器复核发送权限、通信纪元和当前在途身份，再订阅观测、发送命令。操作结束时释放订阅。任一前置检查失败时，结果直接交回动作驱动。[共用事务](../../src/application/tasks/primitives/durable-device-transaction.ts) · [状态投影与业务提交](../spec/state-projection-commits.md)

定位、阀、取液和排液在准备预留时共用请求校验，动作策略负责核对当前节点。刷盘后，执行器在发送回调中重读任务和设备，按在途单元种类、单元与操作编号、实体版本、通信纪元复核预留。取液与清洗双泵还读取预留所指的库存版本，通过后才订阅观测并发送。普通单命令共用登记与终态处理，定位保留故障锁定分支，清洗双泵单独核对组与成员事实。UV 由其执行器核对预算占用。[预留复核](../../src/application/tasks/primitives/device-reservation-checks.ts) · [取液执行器](../../src/application/tasks/primitives/intake-pump-executor.ts) · [双泵执行器](../../src/application/tasks/cleaning/shared/clean-parallel-pump-executor.ts) · [UV 执行器](../../src/application/tasks/actions/uv-task-executor.ts)

## 登记与终态

设备端口返回登记和终态两个结果。登记匹配本次操作及通信纪元后，记录器持久化 Pico 请求编号。普通单命令收集当前操作的首份终态观测，比较登记编号、通信纪元、操作身份和原始终态内容。事实记录的回执属于原存储世代，执行器才将其交给动作结算。预留已发布后，登记缺失、终态不符或写入失败会阻止后续推进，已记录的事实可供恢复核对。[登记与终态处理](../../src/application/tasks/primitives/durable-device-transaction.ts) · [设备端口](../../src/ports/device.ts)

定位查询还需核对所读位置与原始终态。双泵清洗还需两份成员事实。两种执行器各自选择相应观测，保留相同的操作、通信纪元与刷盘回执检查。[定位查询](position-valve-pump.md#查询与直接推进) · [双泵结算](cleaning-engine.md#废液排放)

## 业务结算

添加和滴加的驱动共用生命周期发布方法。提交前复核会话，提交返回后先核对回执状态及重复提交的编号，再复核会话和回执的存储世代。驱动从存储重新读取任务与设备，匹配已发布实体后才交给下一阶段。各动作保留自己的提交类型和错误码。[生命周期发布](../../src/application/tasks/transfer/shared/transfer-lifecycle-publisher.ts)

预留和结算各有独立提交编号。动作上下文按固定标定和已确认执行量构造任务、设备及必要库存的替换。统一写入器检查实体身份、预期版本及结算身份。任务结果引用事实事件。结算提交获得回执后，驱动才能把已发布的新版本交给下一阶段。重放依靠日志中的替换、结算身份和事实恢复状态。未确定执行量的操作保留待核对影响和相应占用。[业务写入状态](../../src/infrastructure/persistence/business-commit-state.ts) · [持久化与恢复规格](../spec/persistence-and-recovery.md)
