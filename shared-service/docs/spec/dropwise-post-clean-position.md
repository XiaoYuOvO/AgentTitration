# 滴加后置清洗首次废液位定位

## 范围

[滴加收尾](<dropwise-batch-finish.md>)在总量送满且针筒精确为空时，为正post_clean_count创建PostClean/Inspect。本入口复用原定位、查询和私存重算，串联Inspect、Lift、Waste、Lower，成功停在IntakeValve。[后置清洗连续驱动](<dropwise-post-clean-driver.md>)串联液路、循环及末次抬针，[完整滴加驱动](<dropwise-driver.md>)在清洗Done后完成父动作，支持固定正次数后置清洗。

## 已送量捕获

DropwiseDeliveredContext保存固定定义和冻结任务，统一核对零清洗完成及正次数清洗的已送量。当前任务Running，开始时间有效，暂停、取消、结束、在途和父在途为空；当前动作为滴加，父PostClean，动作身份和下标一致，传输及父deadline为空。

总量须等于固定量化正总脉冲，累计送达等于总量；份下标为固定最终份，份量等于portionSteps，份内送达等于份量，批次下标小于总脉冲。唯一动作预算匹配固定请求量和SYRINGE标定、used_steps等于累计量，全部预算reserved为0。计量错误映射DropwiseIntakeError.InvalidState。原零清洗完成从此捕获继续检查零次数、空清洗子进度及原设备、来源、位置和时间条件，完成行为保持。

## 专用定位上下文

DropwisePostCleanPositionContext持有已送量捕获和冻结设备。清洗策略为Post、循环下标0、次数等于固定动作正post_clean_count，废液位等于actions.post_clean.waste_id，子deadline及在途为空，子节点区别于父节点。阶段限定Inspect、Lift、Waste和Lower。

固定药品网格来源须唯一有效。来源依赖允许直接复用的空捕获，或真实补取保留的唯一同来源、同批、同版本与库存身份。定位依赖采用完整当前设备、平台、XYZ、针筒、阀、液路及原药品来源捕获，不读取库存或重新计量。

检查未知针筒或未决影响返回锁定暂停；已知非空或当前依赖失配返回前提失败。首段只接受空针筒，保留原父分份和预算。Inspect解析固定后置废液位并纯推进Lift；Lift/Waste/Lower使用原PositionMotionContext与静态完整阶段类表，成功后依次到Waste/Lower/IntakeValve。候选仅更新父节点序号、清洗阶段和完整依赖。

## 定位、查询与发布

新增DropwisePostCleanPositionReservation、prepareDropwisePostCleanPositionAdvance及DropwisePostCleanPositionQueryContext，在原DropwiseStage.PostClean位置工厂装配具体类。定位预留保存两级在途和原设备未决影响，成功结算刷新依赖；纯推进只替换任务。保留原份下标、最终份量、累计量、预算、可信液路和库存。

DropwisePostCleanPositionExecutor与DropwisePostCleanPositionQueryExecutor浅继承原发送器，作用域绑定当前任务版本、动作身份和清洗子节点。旧滴加来源/目标及添加后置发送器拒绝本进度；本发送器拒绝零次数、错误子节点和IntakeValve之后的阶段。

查询仅接受Lift/Waste/Lower，按原Z/平台/Z静态选择器使用STATE。查询要求已知空针筒、完整依赖及原查询前提，保持父清洗阶段和计量。与原定位提交相同，刷盘完成前零发送，私存和重放按当前具体工厂重算候选。UNKNOWN和结算失败保留原预留，恢复中断后旧结算拒绝。

## 关键验证

纯候选覆盖四阶段、固定后置废液位区别于前置、药品来源空捕获/真实补取捕获、最终份及预算保持、固定次数/来源/计量错误拒绝，以及非空、未知、旧依赖阻止推进。运行测试从Accepted真实10份滴加及最终收尾创建正次数Inspect，不合成运行期Done；串联纯推进、必要查询、MXY和MZ至IntakeValve，并验证全日志重放。

关键故障覆盖旧版本/父节点/旧发送器拒绝、预留同步前零发送、预留或结算失败、UNKNOWN，以及候选份量/预算/清洗阶段篡改在私存和合法哈希重放拒绝。回归零清洗完成、完整父驱动、原添加后置定位及滴加目标定位。

先独立提交方案再编码。运行npm run typecheck、npm run generate、npm run lint；关键Vitest逐文件forks、单Worker、8GiB堆上限，最多3轮。保留用户文件及旧运行数据；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)，M1-G2全验收后立即暂停人工审查。
