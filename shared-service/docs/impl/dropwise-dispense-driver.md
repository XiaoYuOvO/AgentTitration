# 滴加目标连续排液与等待续接

[DropwiseDispenseDriver](<../../src/application/tasks/dropwise-dispense-driver.ts>)按[连续排液规格](<../spec/dropwise-dispense-driver.md>)将已准备目标传输从Target/Lift推进到Dispense/Done。泵阶段未到原期限时返回Waiting，到期继续实际排液和安全抬针。父动作和批次交接仍由原收尾提交负责。

## 受控上下文

[目标上下文](<../../src/application/tasks/dropwise-dispense-context.ts>)用完整TransferStage读取器表捕获原领域对象。目标定位和阀阶段使用create，泵阶段使用createDispense，已确认排液阶段使用createDispenseLift。每次读回保留固定定义，复核动作身份、下标和原传输节点。

初始接受当前版本的Target/Lift或无在途Dispense/Pump。Pump入口支持等待续接与新实例接管，运行、暂停、取消、计量和依赖前提仍由原目标上下文检查。Done再经DropwiseBatchContext核对泵后计量、预算、可信余液、安全高度和完整设备依赖。

## 固定处理器与期限

[静态阶段表](<../../src/application/tasks/dropwise-dispense-driver-stages.ts>)复用原共用定位、查询、阀、泵和Done处理器，只为Pump装配期限处理器。处理器先调用原inspectInterval，Waiting直接返回原期限和剩余毫秒数；Ready才交给原泵处理器。原加水、添加和来源取液的结果类型及循环保持原值。

[独立结果契约](<../../src/application/tasks/dropwise-dispense-execution.ts>)包含Succeeded、Waiting、Rejected和Blocked。Waiting读回核对任务两个版本及设备版本均未增加，保存当前任务、原期限与剩余时间；重复早到不产生新日志、泵预留或发送。

实际排液继续经过原泵工厂的强制期限检查，预留刷盘后才发送。成功同时更新两层已送量和预算，保留精确后续余液及来源库存。部分份清旧期限、非最终满份保存新期限，安全抬针使用真实泵后期限。

## 等待会话与故障

同一实例跨等待保存固定定义、原任务及动作/传输身份、存储代次和通信代次。调用方使用当前任务版本继续，错误身份普通拒绝并保留原会话。每步及读回前核对普通存储授权和两种代次，跨代次阻塞。

新实例可从当前Pump捕获同一期限，仍须通过全部原泵前提。正式恢复的Interrupted任务在初始捕获被拒绝，不自动发送。运行期间首个失败保留原代码和阶段，清除等待状态并阻塞实例；UNKNOWN及同步失败保留原执行器已发布预留，停止后续抬针。

请求及快照引用分别捕获，忙碌调用拒绝。每步成功后核对原任务、设备版本增量；阀和泵清空定位关联，运动、零位移和查询替换关联，Done要求末次抬针关联存在。

## 验证入口

[连续排液测试](<../../tests/application/dropwise-dispense-driver.test.ts>)及[模拟Pico夹具](<../../tests/fixtures/dropwise-dispense-driver.ts>)覆盖直接余液和真实补取后的连续排液、预算及精确余量、库存原值、抬针关联、继续收尾和完整重放。

真实下一份链从Target/Lift完成定位切阀后Waiting，核对期限前1ms重复调用零日志零发送、错误身份保留会话、同实例恰好到期和新实例接管。真实排空补取路径沿原期限完成取液，补取耗时已过期时不再等待。

故障范围包括初始拒绝、同步前旧值与忙碌隔离、泵预留及结算同步失败、UNKNOWN保留、等待跨两类代次阻塞，以及正式恢复后的旧请求拒绝。

首轮关键验证8个文件、75项通过：新增连续排液14项、下一份持久化门控9项、来源连续取液9项、目标定位9项、排液泵8项、抬针8项、原添加排液8项和加水排液10项。类型检查、构建及145份契约生成通过；lint为0错误、153条警告，警告数保持原值。

[完整滴加父驱动](<dropwise-driver.md>)串联原分份、等待、可选[后置清洗](<dropwise-post-clean-driver.md>)及[父完成](<dropwise-completion.md>)。正式装配见[滴加运行会话](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
