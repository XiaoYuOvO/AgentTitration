# 滴加批次收尾提交与重放

## 范围与入口

prepareDropwiseBatchFinishCommit将[批次收尾](<dropwise-batch-finish.md>)的单任务候选接入原串行写入器。保留部分份续批、非最终满份Interval和最终PostClean三条规则，不重新计量、重置期限或发送设备命令。

输入沿用DropwiseBatchInput。DropwiseBatchCommitIdentity包含commit_id、operation_id、parent_node_id、当前已完成transfer_node_id、clean_node_id和correlation。父及传输节点须匹配当前未完成滴加进度，后清洗节点由原纯候选按实际需要核对；关联绑定当前任务、动作和操作，移除原生单元、通信代次、Pico编号和成员字段。

## 闭合契约

DropwiseLifecycleOperation增加FinishBatch，值finish_batch。DropwiseBatchFinishCommitSchema与RecordSchema沿用dropwise_lifecycle_committed，payload保存具体操作、null的action_result、设备身份及预期存储版本、父节点、已完成传输节点、可空清洗节点和now_ms。

changes恰好替换一个已有任务，input_event_ids与settlement_keys为空，不含库存字段或设备替换。生命周期草稿、记录和业务联合为各操作保留独立判别变体，完整操作集合见[父动作完成契约](<dropwise-completion.md#两实体完成与液路记录>)。

草稿和日志校验由完整静态操作表分别编译各具体校验类。生成脚本输出各草稿、记录及联合，保留类型与payload的判别关联，未知操作保持未支持。

## 私存重算与发布

FinishBatchMatcher读取当前私存任务和设备，核对设备预期存储版本，调用同一prepareDropwiseBatchFinishCommit重建完整草稿并逐值比较；任务CAS沿用原规则。当前库存不参与候选或替换，来源捕获版本保持。

阶段、份下标及份量、两层已送量、批次、预算、原deadline、来源依赖、清洗次数及节点和全部替换必须与私存重算一致。同版本外部内容副本不能把本应补取的分支改成Target，也不能伪造空内容启动清洗。

同步前查询返回原Dispense/done及已用预算，成功后一次发布交接任务；设备、来源库存、针筒内容、液路和已用预算保持。相同内容重试返回原回执，排队旧收尾在前序发布后拒绝。同步失败保留此前发布状态，并冻结后续普通提交。

收尾不新增定位查询锚点，原prepare_intake/prepare_target锚点规则保持。[下一份准备与排液门控](<dropwise-next-portion.md>)承接已发布Interval并保留期限。

## 重放与恢复

日志重放使用同一匹配器和当前私存重算。合法哈希不能替代份进度、预算、期限、依赖和清洗规则。正式恢复中断任务，保留已发布的交接进度及预算。已发布同内容重试只返回同一日志位置的回执，storage_epoch按本次恢复代次重绑定；未发布旧收尾、换新提交身份的旧内容和恢复后重新构造的候选均不能推进。

## 实现与验证

扩展contracts/dropwise-lifecycle-commit、application/tasks/dropwise-lifecycle-draft、持久化dropwise-lifecycle-validation及business-dropwise-lifecycle-matching；接入现有业务草稿与日志Codec校验，更新scripts/generate.mjs，无新增依赖。

独立模拟Pico通过直接复用和完整补取两条入口完成实际排液与抬针，再提交首份收尾。验证Interval固定下一份、期限及预算原值、零新增发送、完整重放和回执幂等。部分份Target/Source、最终余液PostClean与空内容清洗分支用真实纯泵及抬针结果核对同一私存匹配器；完整多份串联由[完整滴加驱动](<dropwise-driver.md>)覆盖。

主要故障覆盖同步前旧值可见、排队旧候选、同步失败冻结，合法结构的份/期限/预算/依赖/身份/设备版本篡改在私存及合法哈希重放拒绝，同版本读取副本不能改变分支，闭合变体与本地任务模式拒绝，以及交接前后正式恢复拒绝旧候选。

先单独提交方案再编码。运行npm run typecheck、npm run generate、npm run lint；Vitest按文件forks、单Worker、8GiB堆上限，回归批次纯收尾、目标准备持久化、排液抬针发送和原添加收尾提交。关键验证最多3轮。保留用户文件与运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)，M1-G2全验收后暂停人工审查。
