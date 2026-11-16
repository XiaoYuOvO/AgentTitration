# 滴加下一份准备与实际排液门控

## 范围

[收尾提交](<dropwise-batch-commit.md>)发布Interval后，立即选择下一份准备路径，允许补取和定位抵扣已保存间隔。实际排液泵在下一份首次排液前检查原deadline，到期前既不预留也不发送。完整串联见[完整滴加驱动](<dropwise-driver.md>)，后置清洗由[后置清洗连续驱动](<dropwise-post-clean-driver.md>)执行。

## 受控下一份捕获

DropwiseNextPortionContext接收task、device和now_ms，捕获ValidatedTaskDefinition与当前冻结实体。任务为Running、已开始未结束、无暂停/取消/在途，当前动作为未完成Dropwise/Interval，动作身份匹配，父pending、传输和清洗子进度为空。

portion_index须大于0，portion_delivered_steps为0，dropwisePortionMatches验证固定总量、固定下一份量和累计已送量；deadline须是有效整数日期。唯一预算请求、标定和版本正确，used等于累计量且所有reserved为0，当前时间与创建/开始/更新时间有序。

设备同步空闲、许可开启、无未决影响；XY在固定目标管、Z已确认停止在0。针筒能力、参考、停止、位置、版本及行程有效，液路与内容已知且容量内。按固定source坐标唯一匹配active网格来源，非空内容同来源同批；来源捕获为空或唯一固定来源，完整intake依赖与当前设备同值。库存不参与选择。

prepareDropwiseNextPortion只生成单任务替换，清除空传输的状态保持；内容有完整标定脉冲时进入Target且批次保持，否则Source且批次加1。份下标、份量、两层已送量、预算、原deadline、设备与库存保持，父node_index和任务三个版本各加1，经任务Schema后深复制冻结。

## 准备阶段期限传递

新增独立dropwisePreparationDeadlineMatches，不改变原dropwisePortionMatches的纯分份语义。准备状态中，portion_index大于0且份内量为0时必须保留有效deadline；首份或份内已有排液时须为null。

来源准备、来源定位、取液阀、取液泵、取液后抬针、目标准备、目标定位及排液阀沿用该期限规则，并保持原分份、预算、来源批次和依赖检查。只定向替换原deadline必须null的守卫，不扩大其他准入。

吸液泵及其下一进度保留前份deadline。排液泵预留仍保留当前待间隔期限，但unit.next_progress必须显式为null；实际成功后部分份清除旧期限，满份且尚有下一份按原成功结算规则创建新期限，最终份为null。

已确认排液后的抬针仍按泵后部分/满份/最终份规则检查，不把重建泵前计量的对象交给准备期限谓词。

## 只读等待与强制门控

DropwiseDispensePumpContext输入增加必需now_ms。私有capture复用原固定目标、份内选量、预算、内容、阀和设备前提；时间须有效且不早于当前任务更新时间。

inspectInterval返回闭合DropwiseIntervalDecisionKind：

- Waiting：尚未到原deadline，保存原deadline_at与整数remaining_ms。
- Ready：期限为空或当前时间已到。

两种结果均深冻结，不改实体、预算或日志，也不发送命令。暂停、取消、旧依赖和错误阶段不能被等待检查放行。

create和原createPumpReservation必须检查Ready，否则返回WaterPumpError.PreconditionFailed。原PumpExecutor在发送前返回Rejected且保持可重试，早到不写预留、不发送；到期再次执行时重新核对当前任务和设备。私存及重放沿同一泵工厂使用记录now_ms复核期限，不绕过门控。

## 闭合下一份提交

DropwiseLifecycleOperation增加PrepareNextPortion，值prepare_next_portion。新增DropwiseNextPortionCommitSchema与RecordSchema，payload包含设备身份及预期版本、当前父节点、now_ms、具体操作与null的action_result，不含传输或清洗节点。

prepareDropwiseNextPortionCommit核对父节点并绑定当前任务、动作和操作，去除原生关联字段。changes恰好一个已有任务，事实输入及结算键为空。全部具体变体纳入完整静态草稿/记录校验器及生成入口，当前联合见[父动作完成契约](<dropwise-completion.md#两实体完成与液路记录>)。

PrepareNextPortionMatcher读取当前私存任务和设备版本，以同一应用入口重算完整草稿。原期限、路径选择、批次、预算、计量及依赖都须逐值一致；同步发布、幂等、合法哈希重放、同步失败冻结和正式恢复拒旧沿用原生命周期提交。此提交不新增定位锚点，后续来源/目标准备仍建立原锚点。

## 验证

纯验证覆盖Interval提前选择Target/Source且原期限不变，准备/吸液/抬针/定位传递期限，Waiting边界、恰好到期及已过期、首份无等待、部分份清旧和满份换新，原分份/预算/依赖/身份/时间拒绝与捕获隔离。补齐原测试直接构造后续份p0时缺失的前份期限。

实际模拟Pico串联首份排液抬针收尾、下一份提交和定位切阀，核对早到零预留零发送、同执行器到期成功、只结算一次两层用量、完整重放。另从首份恰好排空进入补取，沿同一期限完成实际取液和定位，逻辑时钟覆盖补取耗时已抵扣，不重新起算。

关键持久化故障覆盖下一份同步前旧值、旧候选、合法结构的期限/路径/计量/预算/依赖篡改在私存和合法哈希重放拒绝、同步失败冻结及恢复后不自动放行。保留原收尾、取液、目标和排液关键回归。

先单独提交方案再编码。运行npm run typecheck、npm run generate、npm run lint，Vitest按文件forks、单Worker和8GiB堆上限；同一功能关键验证最多3轮。保留用户文件和运行数据，正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)，M1-G2全部验收后暂停人工审查。
