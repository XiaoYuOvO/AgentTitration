# 独立清洗原期限等待

## 范围与前提

[取液](<standalone-clean-intake-pump.md>)完整成功后，独立父进度处于当前合法循环的 Settle。本入口读取本次已保存 deadline_at，未到期返回原期限及剩余时间，到期只更新任务至 DispenseValve。[排液阀](<standalone-clean-dispense-valve.md>)与[循环交接](<standalone-clean-cycle.md>)承接后续液路；抬针和服务受理由后续增量装配。

prepareStandaloneCleanWait 通过 StandaloneCleanContext 核对固定任务、独立父身份、运行及无暂停取消在途，限定当前合法循环的 Settle 和非空期限。当前时间须为有效整数毫秒。

固定 syringe_clean 来源须有效且为 Fixed，库存唯一、已知、批次匹配并无未决影响。完整依赖须等于本次设备、来源和库存的 intakeDependencyVersions。设备未决影响为空，液路与针筒内容已知，内容来源、批次和精确体积匹配独立 aspirate 的固定脉冲与标定。

## 决策、提交与重放

未到原期限返回 CleanWaitDecisionKind.Waiting，保持日志和全部实体原值。到期构造原 clean_wait 单任务草稿，阶段改为 DispenseValve、期限清空、节点下标及任务版本增加 1。设备、库存、来源依赖、预算和循环字段保持原值，关联去除原生单元及通信编号。

clean-wait-factory 增加完整 ActionType 静态表及具体 Clean 处理器。Add 仍按原 AddStage 表选择前、后置等待，其他动作保持未支持。私存匹配和重放复用原入口，从当前任务、设备、全部库存和记录 now_ms 重算全部候选。原期限不得按本次调用时间重建。

原同步发布、同内容去重、版本及任一任务在途门禁继续生效。候选篡改或提前推进拒绝；同步失败保留 Settle 及原期限。正式恢复中断任务，恢复后的实体拒绝旧候选。

## 执行入口

CleanWaitExecutor 的请求增加绑定动作的泛型，默认保持 Add。原匹配函数改为受保护方法；准备错误分类也由受保护方法提供。默认行为及 PostCleanWaitExecutor 保持原接口和逻辑。

StandaloneCleanWaitExecutor 绑定 Clean 并浅继承原核心，覆盖父身份匹配、决策及专用上下文错误分类。请求绑定当前任务版本、动作下标及独立父节点，限定 Settle。原单实例忙碌、普通存储授权、刷盘回执和存储代次检查保持一致。等待入口不持有设备发送能力。

## 验证

通过实际 AT1 和独立模拟 Pico 完成定位、切阀和取液后验证原期限前 1 ms 零写入，精确到期推进且零发送，并完整重放。补充旧版本与节点拒绝、依赖或内容失配、私存提前推进和阶段篡改拒绝、同步前可见性、同步失败、同内容重试及恢复后旧候选拒绝。

回归原后置取液与等待、前置等待及独立取液主流程。运行类型检查、构建及 Schema 生成和 lint，关键测试按文件执行。本增量从第 1 轮计数，最多 3 轮，遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)。
