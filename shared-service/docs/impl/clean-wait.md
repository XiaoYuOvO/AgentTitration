# 清洗原期限等待

[清洗等待判定](<../../src/application/tasks/clean-wait.ts>)按[清洗等待规格](<../spec/liquid-path-and-cleaning.md>)读取保存的原截止时间。到期前返回剩余毫秒数，到期后构造进入 dispense_valve 的单任务候选。

## 受控判定及提交

前置入口使用 PreCleanContext，后置入口使用 PostCleanContext.createFilled。两者均复核首次清洗循环及两级空在途，前后置参数分别取固定策略。来源和库存由固定 syringe_clean 绑定选取。完整设备及来源依赖须与取液结算保存值一致，清洗液量通过[共用内容检查](<../../src/application/actions/pre-clean-context.ts>)按精确分数核对。

Waiting 返回原 deadline_at，不改变实体或追加日志。Advance 只更新任务版本、进度序号及时间，并增加父 node_index。清洗阶段进入 dispense_valve，deadline_at 清空，其他实体及预算保持原值。

[提交契约](<../../../contracts/src/simulation-commit.ts>)提供独立 clean_wait 草稿和记录。载荷绑定设备和来源库存的身份及版本，记录本次 now_ms。关联绑定任务、动作及操作身份，并剔除原生编号。事实和结算键为空。

## 私存及执行入口

[等待匹配器](<../../src/infrastructure/persistence/business-clean-wait-matching.ts>)从当前私存实体调用[静态等待工厂](<../../src/application/tasks/clean-wait-factory.ts>)，通过完整动作表分别选择前后置添加入口或[独立清洗入口](<standalone-clean-wait.md>)。匹配器重新判定原期限，并比较完整候选。未到期、错误依赖和期限篡改均拒绝。所有任务无在途后才能提交。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在同步成功后发布任务及回执。重放采用原日志 now_ms 和同一匹配器。同内容重试返回原回执，正式恢复中断后拒绝旧候选。

[CleanWaitExecutor](<../../src/application/tasks/clean-wait-executor.ts>)默认 Add 泛型核对请求的版本、动作及清洗子节点，默认决策限定前置清洗。[后置发送器](<../../src/application/tasks/post-clean-wait-executor.ts>)浅继承并覆盖受控决策方法。[独立发送器](<standalone-clean-wait.md>)绑定 Clean 父节点，覆盖匹配、决策和准备错误分类。入口保存请求副本并串行执行。未到期直接返回 Waiting，到期后提交候选。回执和存储授权代次须一致，提交失败或代次变化后实例保持阻塞。

## 验证入口

[连续模拟测试](<../../tests/application/clean-intake-pump-executor.test.ts>)承接实际清洗定位、切阀及取液。精确到期和逾期均进入排液阀阶段，提前重复调用及重放保留原期限。等待期间设备发送次数为 0。

测试覆盖旧请求、父节点、空期限及库存版本变化。私存拒绝提前推进和篡改候选，合法哈希的提前记录仍被拒绝。同步前保留原任务，同步失败保留原期限，存储代次变化使实例阻塞。正式恢复后拒绝旧到期候选。

[后置取液与等待验证](<post-clean-intake-pump.md#验证入口>)覆盖独立后置参数、初始化前固定配置及完整重放。验证同时回归前置取液和等待。到期前的调用保持原期限，私存及重放均使用原结算保存值。
