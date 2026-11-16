# 滴加后置清洗排液阀

## 范围与已填充捕获

[后置吸液及等待](<dropwise-post-clean-intake-pump.md>)推进PostClean/DispenseValve后，本入口切换固定后置排液输出，成功进入ParallelDispense。固定正次数内的液路循环及末次抬针由[后置清洗连续驱动](<dropwise-post-clean-driver.md>)串联，父动作由[完整滴加驱动](<dropwise-driver.md>)完成；正式服务装配见[单滴加运行装配](<runtime-dropwise-service.md>)。

DropwisePostCleanContext新增createDispenseValve，与createFilled共用固定清洗液来源捕获：来源依赖恰好匹配syringe_clean的有效Fixed来源、批次、来源版本和库存身份。库存版本保持原捕获，阀操作不读取库存。已送量、最终份、药品预算、正次数合法循环、固定废液位、父子无在途及设备捕获复用原规则。

createDispenseValve只接受DispenseValve及空期限；createFilled继续只接受Settle及非空期限，原create保持空期限和0/1药品来源。准备排液阀须使用requireCleanContents复核已知清洗液来源、批次及post_clean.aspirate精确名义量，等价分数按交叉乘接受。

## 设备与阀单元

DropwisePostCleanDispenseValveContext复核完整当前设备依赖、同步、空闲、许可、阀能力及无未决影响，阀版本须已知。XYZ参考有效、位置已知且确认停止，位置须等于固定后置废液位及下针深度。命令使用post_clean.dispense_us和valve_settle_ms，来源依赖保持原值。

DropwisePostCleanDispenseValveReservation复用原阀单元、设备预留和成功投影。预留保持DispenseValve，设置父子pending及inflight，阀输出与整体液路退为未知，已知清洗液内容、最终份、两层已送量、药品预算和库存保持。

完整成功核对原命令的OK/F/OUTPUT终态、匹配输出、递增阀版本及稳定时长。结算从原valve_before恢复液路，清除在途，刷新完整设备依赖，仅推进子阶段ParallelDispense，清洗液来源及库存捕获保持。

## 装配与故障

原滴加后置阀工厂完整CleanStage表为IntakeValve及DispenseValve分别装配具体类，其余继续未支持。DropwisePostCleanDispenseValveExecutor浅继承ValveExecutor，独立作用域绑定PostClean/DispenseValve、任务版本、动作和清洗子节点；原取液、目标排液及添加后置入口继续隔离。

预留刷盘后沿原边界检查当前实体、授权、存储与通信代次，再发送VALVE。私存和重放使用同一具体工厂重算预留及原基值结算，无新Schema、事件或日志格式。UNKNOWN和未刷盘结算保留阀预留，恢复中断后旧成功结算拒绝。

## 关键验证

纯候选从真实纯吸液结算及原到期等待构造，使用独立后置输出和稳定时长，验证精确清洗液量、完整来源依赖、两级预留、最终份预算及内容保持。未到期、错误阶段、来源、内容、预算或位置拒绝准备；错误输出、旧版本、稳定不足、UNKNOWN或旧实体拒绝结算。

运行从Accepted真实10份、后置定位、取液阀、吸液及原到期等待后执行VALVE，核对实际后置输出、ParallelDispense、库存原值及全日志重放。主要故障覆盖旧身份/版本/旧入口、刷盘前零发送、双阶段同步失败、UNKNOWN、预算/来源/内容/阶段篡改私存及合法哈希重放拒绝、恢复后旧结算拒绝。大日志比较使用Buffer.equals。

回归原滴加后置吸液等待、取液阀及添加后置排液阀。先单独提交方案再编码；运行typecheck、generate、lint及关键Vitest逐文件forks、单Worker、8GiB，最多3轮。保留用户文件和旧运行数据，M1-G2全验收后暂停人工审查。
