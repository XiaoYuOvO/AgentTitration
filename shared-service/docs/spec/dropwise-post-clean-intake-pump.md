# 滴加后置清洗吸液与原期限等待

## 范围和上下文

[取液阀](<dropwise-post-clean-intake-valve.md>)进入PostClean/Aspirate后，本入口按固定后置量取清洗液，成功三实体结算到Settle并保存期限；到期只推进任务到DispenseValve。[后置清洗连续驱动](<dropwise-post-clean-driver.md>)串联固定正次数内的液路、循环及末次抬针，[完整滴加驱动](<dropwise-driver.md>)负责父动作完成；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

DropwisePostCleanContext.createIntake限定IntakeValve或Aspirate及空期限，首循环采用0/1药品来源，后续采用唯一固定清洗液来源。create保持初始定位边界。createFilled接受当前合法循环，只接受Settle及非空期限，来源依赖恰好匹配固定syringe_clean的来源、批次、版本和库存身份；已送量、正次数、废液位和父子无在途复用共同捕获。

## 固定后置吸液

DropwisePostCleanIntakePumpContext复用prepareCleanIntake，核对Aspirate、已知空针筒和完整当前依赖；同步、空闲、许可、无未决影响及针筒能力、参考、停止、位置和资源版本须有效。XYZ须停止在固定后置废液位及深度，阀输出等于post_clean.intake_us且版本已知。

命令取post_clean.aspirate脉冲和速度，乘固定资源方向，检查单段、行程、速度和超时。名义量按SYRINGE标定精确计算并核对容量。固定syringe_clean须为有效Fixed来源，当前库存唯一、已知、批次一致、无未决影响，可用量覆盖本次量与已有占用。

DropwisePostCleanIntakePumpReservation复用原针筒预留、完整成功投影和精确有理数库存运算。预留保持Aspirate，设置父子pending及inflight，针筒运动和内容降级，清洗液库存增加本次占用，依赖切为清洗液来源及捕获库存版本。原药品库存、最终份、累计量和药品预算保持。

原PMOVE SYRINGE命令、预留、实例、通信代次、Pico编号及完整终态全部匹配后才能成功结算。结算扣库存并释放本次占用，确认精确清洗液内容，last_source改清洗液、清空skip_basis并保存SourceChanged，last_completed_action保持。[成功结算](<clean-intake-pump-commit.md#重算与原子发布>)同步保存管理状态和原截止时间。期限由 now_ms 加 post_clean.before_dispense_wait_ms 生成，单元预告期限保持 null。

原吸液工厂在DropwiseStage.PostClean装配专用类，DropwisePostCleanIntakePumpExecutor限定PostClean/Aspirate并绑定清洗子节点，库存取固定syringe_clean。前提错误普通拒绝；UNKNOWN或未刷盘结算保留三实体预留。原私存、重放及恢复规则继续使用同一具体工厂。

## 原期限等待

prepareDropwisePostCleanWait通过createFilled，复用原等待的固定清洗液精确内容、当前库存及完整依赖检查；时间为有效整数毫秒，设备和库存无未决影响。早到返回原deadline和remaining_ms，零提交零发送。恰好到期及迟到只更新任务，保留最终份、已送量、预算、库存和设备，增加父节点与任务版本，清空期限并进入DispenseValve。

CleanWaitRequest和CleanWaitExecutor增加原生ActionType.Dropwise的具体参数支持；新增DropwisePostCleanWaitExecutor浅继承，限定父PostClean/子Settle及当前任务版本、动作和清洗节点，准备错误按原拒绝语义处理。原等待工厂增加完整DropwiseStage静态表，仅PostClean支持；原clean_wait日志格式、私存重算与重放时间依据保持。

## 关键验证

纯候选覆盖独立后置脉冲/速度/等待、药品来源0/1、三实体预留、清洗液精确记账、来源切换、原期限及药品预算保持，以及库存不足/旧依赖/错误阀或位置/内容阻止准备，错误实体或不完整结果阻止结算。等待覆盖deadline-1、恰好到期及迟到、旧依赖和错误内容拒绝。

运行从Accepted真实10份、后置定位和取液阀到吸液及等待，核对零发送等待、精确到期、三实体库存和全日志重放。主要故障覆盖旧身份/阶段/旧入口拒绝、刷盘前零发送、reserve/settle及wait同步失败、UNKNOWN、预算/来源/期限篡改的私存及合法哈希重放拒绝，以及恢复后旧候选拒绝。大日志使用Buffer.equals。

回归原滴加后置阀/定位、原添加后置吸液等待和原清洗等待。先单独提交方案再编码；typecheck、generate、lint及关键Vitest逐文件forks、单Worker和8GiB，最多3轮。保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
