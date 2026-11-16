# 滴加批次收尾提交

[收尾提交入口](<../../src/application/tasks/dropwise-lifecycle-draft.ts>)将[纯收尾候选](<dropwise-batch-finish.md>)保存为单任务事务。成功发布份内续批、下一份Interval或最终PostClean，已用预算、设备和来源库存保持。

## 闭合分支与身份

[生命周期契约](<../../../../contracts/src/dropwise-lifecycle-commit.ts>)为各操作保留独立变体，完整集合见[完成提交说明](<dropwise-completion.md#闭合提交与重放>)。FinishBatch只保存当前设备版本、父节点、已完成传输节点、可空清洗节点和本次时间，action_result为null。

提交身份中的transfer_node_id是当前Done子节点，而非下一次传输节点。构造时核对父子身份，绑定当前任务、动作及操作，移除原生单元、通信代次、Pico编号和成员字段。

草稿和记录分别通过[完整静态校验表](<../../src/infrastructure/persistence/dropwise-lifecycle-validation.ts>)编译各具体Schema，未知操作保持未支持。新提交和记录纳入公共业务联合及契约生成。

## 私存重算和发布

[FinishBatchMatcher](<../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.ts>)读取当前私存任务与设备，复核设备版本，调用同一应用入口重建完整草稿并逐值比较。任务CAS同时生效，来源库存既不重读也不替换。

同版本读取副本不能改写原期限、内容或清洗前提来选择不同分支。份状态、预算、来源依赖、清洗次数和节点同样参与完整比较。

同步前仍读取原Dispense/done，成功后一次发布交接任务；不产生设备发送，不再次扣预算或库存。重复同内容提交返回原回执；排队旧候选在前序发布后拒绝，存储故障保留此前发布状态并冻结普通提交。

## 重放与恢复

原日志重放通过同一生命周期匹配器重算，合法哈希仍须通过当前业务规则。FinishBatch不新增定位查询锚点，下一次准备继续按原规则保存锚点。

正式恢复中断任务，保留已发布交接进度和已用预算。已发布同内容重试仅返回同一日志位置的回执，storage_epoch绑定本次恢复代次；未发布或换新身份的旧内容及恢复后重构均不能继续推进。

## 验证入口与范围

[收尾持久化测试](<../../tests/persistence/dropwise-batch-commit.test.ts>)使用独立模拟Pico，从直接内容复用和完整补取两条链完成实际排液及抬针，再发布首份Interval，核对固定下一份、原期限、预算和设备库存原值、零发送、完整重放及幂等。

主要故障包括同步前旧值与排队候选、同步失败冻结、合法结构篡改在私存和合法哈希重放拒绝、同版本期限副本、闭合变体和本地模式，以及交接前后恢复拒绝旧候选。其他Target/Source/PostClean分支从真实纯泵和抬针结果调用同一匹配器验证，不冒充多份运行时。

联合验证覆盖5个文件、49项：收尾提交10项、纯收尾15项、目标准备提交9项、排液抬针执行8项、原添加收尾提交7项，均已通过。恢复用例在第三轮定向验证2项通过，其余已通过测试未重复运行。类型检查、构建及143份契约生成通过；lint为0错误、150条警告。

[下一份准备与门控](<dropwise-next-portion.md>)已携带原期限完成补取抵扣和实际排液前检查。[完整滴加父驱动](<dropwise-driver.md>)串联该入口，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
