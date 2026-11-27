# 共享服务数据与端口契约

共享服务的输入、持久化记录和进程内类型遵守[公共类型约束](<../../../docs/spec/typescript-domain-model.md>)。跨组件请求及响应见[客户端接口](<../../../docs/spec/client-api.md>)。状态由服务保存，动作通过端口读写设备和存储。

## 身份与数据边界

实体外层包含 entity_kind、entity_id、version、value。任务、设备、来源库存各自按种类与 ID 定位。UUID 标识任务、动作、节点、操作、事实和提交。版本为正安全整数，进度序号初值为 0。版本耗尽关闭对应的修改入口。存储世代、通信纪元与协议编号分别标识存储、连接和设备侧执行条件。

| 对象 | 主要字段和约束 |
|---|---|
| 任务 | task_id 与实体 ID 一致。plan、snapshot、action_ids 及选用的 acceptance_resources 固定；action_index、progress、pause、inflight_unit、budgets 和 cancel_intent 随提交推进。created_at、updated_at 必填，started_at、finished_at 可空 |
| 设备 | device_state_version 关联状态依据。设备保存通信纪元、模式、许可、资源版本、参考、位置、阀输出、停止、液路及未决操作。已知值关联证据，未知值包含原因及可空的待核实参考值 |
| 来源库存 | entity_id 为 source_id，batch_id 可空。已知 remaining 及 reserved 以纳升的非负精确比例保存；未知余额保存为 null。在途预留与 unresolved_effects 按原操作保留 |
| 任务预算 | action_id、action_index、budget_nl、used_steps、reserved_steps、calibration_id、calibration_version。受理时已用和预留均为 0，列入预算的动作是添加、滴加、滴定、加水和 UV |

外部液量使用 JSON 数字，整数纳升及脉冲使用规范十进制字符串，精确比例的分母为正。版本、余量、库存和预算的更新属于同一业务变更。量化与容量遵守[数值契约](<../../../docs/spec/numeric-contract.md>)。

## 计划、快照与资源

服务以同一组校验取得[计划执行条件](../../../docs/spec/plan-contract.md#校验顺序与错误)。只读校验读取当前投影并试算候选。正式提交在同一实例、修订及执行身份的串行受理中复检，以持久化回执发布占用。两者报告相同的可预知阻断及稳定标识。来源孔缺液面或行程依据时，保留对应布局处置项，依赖该项的整份试算指向同一标识。固定清洗入口未绑定时，入口绑定可处置，其库存检查待绑定后复检。排空点未确认且缺空筒交接时，排空点确认可处置，交接依赖该确认。修复上游后，复检保留仍缺的独立项并重新计算依赖。

单实验名额和所需来源的占用以未结束任务的固定计划、布局和快照为依据，重启后可重新取得。任务持有来源期间，编辑和导入准备提交该来源或其库存的新值时，服务返回占用任务编号。独立模拟布局与现场登记库各自使用自己的库存。执行单元仍按原编号精确预留、扣减和释放液量，任务结束后释放来源占用。

服务将分配的任务标识、动作标识、提交标识、请求关联和受理时间组成内部只读参数。受理时核对任务关联、动作数量及时间，生成的任务和提交记录按各自的持久化契约校验。公共 Schema 索引公布计划、受理资源、请求与记录。内部参数由共享服务维护。

服务按[计划输入](<../../../docs/spec/plan-contract.md>)展开缺省值，给每项动作分配唯一 ID。分析返回固定计划、按顺序排列的液体动作与等待动作、目标容量汇总，或带原字段 JSON Pointer 的问题数组。液体动作保留请求纳升、量化总步数、精确名义体积、来源及批次、标定版本与目标。等待动作保留整数毫秒，目标汇总保留初始量、计划量、容量与最大占用。UV 走固定入口。

模拟快照包含配置身份、版本、布局、来源、三泵标定、运动资源、动作参数及来源绑定。content_hash 为省略自身字段后对完整快照的 RFC 8785 编码计算的 SHA-256。结构、哈希、格位和绑定的唯一性、引用、通道、标定比例、行程及方向在固定前校验。实时库存和设备参考由执行前读取。默认值见[服务配置](<runtime-and-discovery.md#配置分组>)。

任务固定选用的项目、模型和批次浓度。项目按 ID 与版本匹配，模型按 ID 匹配，模型内标签与类别索引唯一，索引按顺序覆盖 0 至 N−1。批次浓度可空，已知 0 作为有效输入。项目、标签、来源批次及浓度依据须相互匹配。历史任务省略可选资源时，按其动作所需资源处理。固定条件及实时复核见[固定任务与执行上下文](<domain-objects-and-contexts.md>)。

## 动作进度与执行单元

ActionProgress 的公共字段为 schema_version、action、action_id、action_index、node_id、node_index、stage、dependency_versions、pending_unit_id 和 completed。进度和结果的变体按实际动作关联。实体 version、管理状态 task_version、计划 plan_revision 和进度 progress_seq 分别推进。独立清洗在末次抬针后可保存 stage=done、completed=false，动作完成提交再设置 completed=true。

dependency_versions 记录 device_state_version、相关资源版本、平台版本、阀版本、液路版本，以及各来源的 source_id、batch_id、source_version、inventory_id 和 inventory_version。可空字段表示本节点对该状态没有版本依赖。

device 和 parallel 决策携带原生命令、单元与操作身份、依赖版本及成员业务影响。单原语包含下标 0，显式并行组保留协议成员顺序。每个成员单独保存来源、批次、标定、请求步数、目的地及液路影响。wait 保存绝对截止时间。pause 保存暂停身份、原因、锁定状态、所需处置项和允许操作。done 在 result 内保存完成进度、时间和唯一证据列表。对应的操作、预留、登记和结算关系见[动作调度](<command-and-task-lifecycle.md>)。

滴定的开放窗口由 dose_epoch 标识。active_segment 保存请求、逻辑操作、设备操作、在途单元和预留步数；refill_request 保存未受理为加液段的补取请求；final_review 保存判断身份、进度、截止时间和结论；endpoint 保存已确认结论及来源事件。阶段及恢复规则见[滴定](<action-titrate.md>)与[预算和恢复](<titration-budget-and-resume.md>)。

## 设备与存储端口

设备端口以未编号描述入队，在发送前固定通信纪元、Pico 请求编号及操作身份。同一通信连接同时最多有一个待登记请求。业务操作和人工查询在发送意图刷盘后下发设备，登记确认及观测分别保存。服务定时保活的汇总与异常记录见[持久化与恢复](<persistence-and-recovery.md#权威记录格式>)。发送可能已经发生时，保留原身份和未决影响。重复观测按原操作及成员的事实键关联，冲突计数转入人工核对。业务结算键由原操作、成员和阶段组成，每一阶段只生效一次。

刷盘回执包含 event_id、record_seq、record_hash、segment_id、storage_epoch。相同 commit_id 和内容返回原回执，提交内容不同返回身份冲突。写入结果区分 durable、already_committed、rejected 和 storage_fault。故障回执保存尝试的事件、最后已确认边界及 not_started 或 uncertain。故障前已确认的设备操作与证据仍可追溯。记录和恢复见[持久化与恢复](<persistence-and-recovery.md>)。

权威存储故障后，停止证据缓冲独立于诊断队列，上限 256 条及 1 MiB。优先保留已登记的停止目标、最新的两板结果及缺口摘要。其他证据按时间淘汰并记录缺失条数和时段。恢复写入时保留存留证据及缺口。现场计量和动作恢复见[人工核对](<../../../docs/spec/reconciliation.md>)。
