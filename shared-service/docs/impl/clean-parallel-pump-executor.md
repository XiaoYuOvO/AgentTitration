# 清洗双泵发送

[CleanParallelPumpExecutor](<../../src/application/tasks/clean-parallel-pump-executor.ts>)按[发送规格](<../spec/clean-parallel-pump-executor.md>)串联双泵预留、同板 PAR、三个原观测及三实体结算。完整成功后进入 lift_after。非末次通过[前置循环交接](<pre-clean-cycle.md>)继续液路；最后一次由[末次抬针](<clean-lift-after.md>)进入清洗 done。清洗 done 通过[父添加推进](<clean-parent-advance.md>)交接至 Source，原添加驱动继续药品取液。

## 请求与发送门禁

[共用清洗泵请求](<../../src/application/tasks/clean-pump-execution.ts>)固定 ActionType.Add，并核对任务版本、PreClean 父阶段及清洗子节点。原清洗取液范围复用同一身份门禁和准备错误映射。

共用双泵执行器的动作泛型默认为 Add。前置范围沿用原门禁，[后置双泵发送器](<post-clean-parallel-pump.md>)浅继承并选择后置入口；[独立发送器](<standalone-clean-parallel-pump.md>)绑定 Clean，覆盖父节点匹配、专用预留与准备错误分类。执行器读取 syringe_clean 和 water_pump 当前库存，共用来源只读取一次。原双泵上下文复核内容、位置、阀及来源依赖。准备失败直接拒绝，预留发布后的失败保留实例阻塞。

预留刷盘后，执行器比较当前任务、设备及 WATER 库存与原替换值，并复核授权和通信代次。发送关联采用组身份，清除调用方携带的成员下标。订阅先于 submit，原预留提交身份进入发送意图。

## 三份原观测

[固定观测收集器](<../../src/application/tasks/clean-parallel-observations.ts>)保存成员 0、成员 1 和组终态。筛选器只接受本操作的终态 PMOVE 成员及 PAR 组，首份匹配观测保持原值。收集器最多持有三个观测副本。

执行器先尝试保存登记，等待 ticket 结束后，再依次尝试保存三个槽位。登记或任一观测保存失败时，其余已收到的观测继续尝试保存。保存函数向结算传递成功回执，失败时返回空值。

组观测与 ticket 的原结果须相同，三个原观测的通信代次和 Pico 编号须匹配登记。三个已保存回执均属于原存储代次时，执行器读取当前三实体。原不透明预留核对三个原事实并生成结算。

成功提交释放 WATER 占用并确认空针筒。成员缺失、UNKNOWN、身份失配或结算失败时，原预留及未知候选保持原值。结束时解除订阅，阻塞实例拒绝后续派发。

## 模拟运行与验证

[共用清洗准备夹具](<../../tests/fixtures/clean-pump-runtime.ts>)串联检查、定位、查询、取液、原期限等待及排液阀。原清洗取液测试沿用同一准备流程。[定位运行夹具](<../../tests/fixtures/water-position-runtime.ts>)增加可选 WATER 参考，通过真实参考命令建立资源版本。

[发送测试](<../../tests/application/clean-parallel-pump-executor.test.ts>)使用独立模拟 Pico Worker。主路径核对单条 PAR、两个成员和组终态，并完整重放。共用来源合计扣减 6.75 ml，独立来源保留已完成取液的清洗库存。

门禁测试核对错误阶段、旧身份、缺失库存、同步前不派发及忙碌。预留后的授权、存储代次、库存及通信代次变化均阻塞。保存故障测试核对三份观测保留和后续保存尝试，结算故障核对三实体预留和实例阻塞。

干扰观测与重复观测测试核对固定槽位及首份依据。ticket 的操作、通信代次、Pico 编号和结果分别失配时，执行器拒绝成功结算。

前置双泵发送共 18 项测试。[后置双泵验证](<post-clean-parallel-pump.md#验证入口>)同时回归原发送器及三实体提交，核对独立后置参数、完整事实链及故障恢复。
