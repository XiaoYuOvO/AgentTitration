# 滴加下一份准备与排液期限

[下一份候选](<../../src/application/tasks/dropwise-next-portion.ts>)在Interval立即选择Target或Source，沿准备链保留前份截止点。[排液泵上下文](<../../src/application/tasks/dropwise-dispense-pump-context.ts>)在实际排液预留前检查期限，使补取、定位和排队耗时计入间隔。行为按[门控规格](<../spec/dropwise-next-portion.md>)执行。

## 下一份捕获与选择

[受控上下文](<../../src/application/tasks/dropwise-next-portion-context.ts>)捕获固定任务定义与冻结实体，核对Running/Interval、父节点和动作身份、无子进度及在途、固定分份和唯一预算。设备须同步空闲且许可开启，XY在固定目标管、Z停止在0，针筒和可信内容可用，完整设备及来源依赖同值。

内容至少包含一个完整标定脉冲时选择Target，批次保持；否则选择Source，批次加1。候选只替换任务，增加父node_index与任务三个版本，原份下标、份量、两层已送量、预算和deadline_at保持。设备和库存原值保留。

## 跨准备链传递期限

[独立期限谓词](<../../src/domain/dropwise-portion.ts>)只判断准备状态：后续份尚未排液时保留有效前份期限；首份和份内已有排液时为null。原dropwisePortionMatches继续只检查固定分份和计量。

来源准备、定位、阀、吸液泵及吸液后抬针，随后目标准备、定位和排液阀均传递原期限。吸液单元的next_progress也保留该值，吸液完成后不会重新起算。

排液预留保留待间隔期限，排液单元的next_progress显式为null。成功后部分份清除旧期限；非最终满份以本次结算时间保存新期限；最终份为null。已确认排液后的抬针使用真实泵后期限检查，重建泵前用量只用于固定分份核对。

## 只读检查与强制门控

inspectInterval与create共用完整当前捕获，校验必需now_ms及任务更新时间。未到期返回冻结Waiting，携带原deadline_at和整数remaining_ms；已到期或无期限返回Ready。检查保持实体、预算和日志原值。

create仅允许Ready。原[泵工厂](<../../src/application/tasks/pump-reservation.ts>)及执行器因此在早到时返回PreconditionFailed，尚未提交预留或发送，执行器仍可重试。到期再次执行时重新捕获当前任务和设备；暂停、取消、旧依赖和错误阶段仍会拒绝。

## 闭合提交与恢复

[生命周期草稿](<../../src/application/tasks/dropwise-lifecycle-draft.ts>)新增PrepareNextPortion，限定当前父节点，清除原生关联字段，保存设备版本和now_ms。恰好一个任务替换，事实输入及结算键为空，action_result为null。[契约](<../../../../contracts/src/dropwise-lifecycle-commit.ts>)、草稿校验、日志校验及生成入口完整覆盖各具体变体，联合见[完成提交说明](<dropwise-completion.md#闭合提交与重放>)。

[私存匹配器](<../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.ts>)按当前任务和设备重算完整草稿，逐值比较期限、路径、计量、预算及依赖。下一份提交不建立定位锚点，后续来源或目标准备继续建立原锚点。

同步前读取旧值，成功后一次发布；同内容重试返回原回执，故障冻结普通提交。合法哈希重放使用同一重算入口；提前构造的排液预留也须通过记录now_ms对应的原泵工厂。正式恢复保留原进度、预算和期限并中断任务；旧内容换新身份仍被拒绝，已持久化同内容仅返回绑定本次storage_epoch的原回执。

## 验证入口

[应用测试](<../../tests/application/dropwise-next-portion.test.ts>)覆盖提前选择两条准备路径、吸液与抬针期限传递、Waiting边界及冻结、首份Ready、部分清旧和满份换新，以及身份、计量、预算、依赖和时间前提。

[持久化测试](<../../tests/persistence/dropwise-next-portion-commit.test.ts>)使用[独立模拟Pico夹具](<../../tests/fixtures/dropwise-next-portion.ts>)完成首份实际排液及收尾，再实际排出第二份。直接复用路径核对deadline前1ms零预留零发送、同执行器恰好到期成功及完整重放；首份精确排空路径实际补取，核对耗时抵扣及原期限贯穿吸液单元。

主要故障覆盖同步前旧值、排队旧候选、合法结构与哈希篡改、提前排液预留、同步失败冻结、正式恢复拒旧，以及暂停读取边界。手动暂停/恢复在本轮仅验证读取副本，正式恢复使用commitRecovery。

第二轮联合验证8个文件、79项通过：下一份应用10项及提交9项、原排液泵9项、纯收尾15项及提交10项、吸液泵9项、目标定位执行9项、排液后抬针执行8项。类型检查、构建及145份契约生成通过；lint为0错误、153条警告，新增上下文3条复杂度警告，均在20上限内。生产代码及新增测试已分别完成只读静态审查，未发现确定问题。

[完整滴加父驱动](<dropwise-driver.md>)串联原分份与可选[后置清洗](<dropwise-post-clean-driver.md>)。正式装配见[滴加运行会话](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
