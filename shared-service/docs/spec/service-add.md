# 单添加计划的服务受理

## 范围与显式装配

ServiceApplication 接入仅含 1 条 Add 的计划，执行[首次完整添加驱动](<add-driver.md>)。SupportedPlan.SingleAdd 的公开值为 single_add。装配方须显式加入 supported_plans 并提供 add_factory。

工厂接收原串行业务提交端口和固定快照，返回 AddDriver 的 execute 方法。默认能力保持 AllWait 和 SingleUv。独立运行会话的设备准备和 single_add 能力发布另行接入，本轮提供服务应用入口。

请求权限、去重和跨用途实验名额沿用原应用协调器。预览继续分析完整计划，实际受理由当前装配能力决定。

## 受理预检

服务驱动先构造固定任务受理候选及父节点身份，再调用原 prepareAddInspectionCommit。纯预检只构造候选，不保存检查结果，不发送命令，也不调用工厂。

原检查返回 Paused 时，以 PreconditionFailed 拒绝受理。前置次数由固定快照及[多循环驱动](<pre-clean-cycle.md>)执行。检查结构错误映射 InvalidState，缺少工厂映射 PreconditionFailed。预检失败不登记请求，也不占用实验名额。

预检只核对原检查前提。实际取液选量、库存及行程由后台 Source 原入口复核。AddDriver 按[多批次规则](<add-multiple-batches.md>)累计取排液。当前库存只够部分量时，完成可执行批次；下批无可执行量则阻塞并保留任务、已确认量和名额。

预检候选不发布。任务受理刷盘后，后台从原 Accepted 实体重新提交原子启动与检查。设备发生变化时，驱动可保存 Paused，原物理状态和预算保持原值。

## 后台执行与等待

受理刷盘后，服务返回固定 Accepted 结果，再调用工厂。执行请求绑定原动作、父节点和受理版本 1。每个任务只创建 1 个工厂实例。

AddServiceTaskDriver 使用原实例循环执行。Waiting 返回后，按 deadline_at 与本次时钟计算剩余毫秒数，并调用 clock.sleep。计时位于串行提交边界外，任务查询和其他请求保持可用。

到期后先读回当前已发布任务，再使用当前 task_version 继续原父请求。原工厂保留固定定义及两种代次，当前状态与失败语义仍由 AddDriver 核对。提前醒来时继续遵守原期限，不改变 deadline_at。

前置与后置清洗沿用[双泵整组边界](<service-clean.md#后台执行与完成>)。两成员和组终态均完整成功后结算清洗库存，并按已保存的管理意图暂停或取消。恢复从同一循环的安全抬针继续。

药品取排液的定位运动、阀和针筒泵登记刷盘后接受暂停或取消。定位结算保存当前位置和下一子阶段，恢复沿用[原定位提交](<position-effect-commit.md#重放与恢复>)。阀结算保存输出和液路依据，恢复从原批次的泵阶段继续。[针筒泵结算](<service-water.md#针筒泵单元边界控制>)保存库存、针筒内容或已送量，恢复从原批次的安全抬针继续。结算与管理状态一并提交，重放核对原设备证据和管理意图。取消保留已确认的结果并结束后续步骤。故障或未知终态保留在途单元和预留，交恢复流程核对。

后台在手动暂停期间保留名额和同一驱动实例，等待控制发布或服务退出。任务成功或取消后归还名额。检查暂停以 `task_paused` 结束本次驱动。拒绝、阻塞或异常沿用原服务错误规则。

## 类型与错误

SupportedPlan 的完整静态表增加具体 AddServiceTaskDriver。服务应用选项增加 add_factory，失败联合加入 AddExecutionFailure 和 ServiceAddTaskCode。

受理预检复用 AddIntakeError 和 AddInspectionError。添加错误按完整静态表映射有限公开错误，不把任意异常文本作为错误码。原非添加错误及默认支持范围保持原值。

## 验证

独立模拟 Worker 装配 ServiceApplication，验证以下主流程：

- 单添加受理、原子启动、前后清洗原期限继续及完整完成。
- 请求去重只返回原受理结果，工厂只启动 1 次。
- 等待期间任务查询可用，跨用途请求共享名额。
- 父完成释放名额，后续任务可受理。
- 任务、设备和全部库存完整重放。

关键拒绝覆盖默认能力、缺失工厂及检查暂停。前置多循环核对全部完成后才进行药品取液。同步门禁核对受理刷盘前零工厂调用。运行中暂停、剩余库存不足、写入失败和 UNKNOWN 须保留名额及原受理结果。

测试位于 tests/application/service-add.test.ts，复用原独立设备及周期 PING 夹具。运行 `npm run typecheck`、`npm run generate` 和 `npm run lint`。Vitest 按文件使用 forks、单 Worker 和 8 GiB 堆上限。关键验证最多 3 轮，方案与代码分别提交。
