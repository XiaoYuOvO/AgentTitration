# 滴加后置清洗首次排液阀实现

[排液阀上下文](<../../src/application/actions/dropwise-post-clean-dispense-valve-context.ts>)按[规格](<../spec/dropwise-post-clean-dispense-valve.md>)承接原等待后的DispenseValve，切换固定后置排液输出并进入ParallelDispense。固定次数内的重复液路由[循环交接](<../spec/dropwise-post-clean-cycle.md>)组织，[后置连续驱动](<dropwise-post-clean-driver.md>)负责末次抬针和父装配，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 已填充捕获与当前设备

[共用后置上下文](<../../src/application/actions/dropwise-post-clean-context.ts>)通过captureClean复用唯一有效Fixed清洗液来源及捕获身份检查。createFilled保持Settle及非空期限；createDispenseValve限定DispenseValve及空期限，已送量、最终份、药品预算、固定正次数合法循环和无在途条件保持。

排液阀准备复用requireCleanContents，核对已知清洗液来源、批次与固定后置吸液精确量。设备同步、空闲、许可、阀能力和无未决影响、完整当前依赖、已知阀版本及XYZ参考/位置/停止条件均沿原阀规则复核。阀不读取库存，保留原清洗液库存版本捕获。

## 预留、结算与装配

[阀转换](<../../src/application/tasks/dropwise-post-clean-dispense-valve-transition.ts>)复用原阀单元、设备预留及成功投影。预留保持DispenseValve，设置父子pending和inflight，降级阀输出及整体液路，已知清洗液内容和最终份预算保持。完整成功从原valve_before恢复液路、清除在途、刷新依赖，仅推进清洗子阶段ParallelDispense。

[专用执行器](<../../src/application/tasks/dropwise-post-clean-dispense-valve-executor.ts>)浅继承ValveExecutor，独立作用域绑定任务版本、动作及清洗子节点。完整CleanStage工厂分别装配取液阀和排液阀具体类，其余保持未支持。私存与重放使用同一工厂重算预留和原事实结算；UNKNOWN和未刷盘结算保留原预留，恢复后的旧结算拒绝。

## 关键验证

[纯候选测试](<../../tests/application/dropwise-post-clean-dispense-valve.test.ts>)从真实纯吸液结算及到期等待构造，使用独立1900us/850ms后置参数，覆盖0/1药品来源到清洗来源、精确及等价分数内容、来源版本捕获、两级pending、最终份预算及内容保持、旧阶段和不完整结果拒绝。

[运行测试](<../../tests/application/dropwise-post-clean-dispense-valve-executor.test.ts>)通过[夹具](<../../tests/fixtures/dropwise-post-clean-dispense-valve.ts>)从Accepted真实10份、后置定位、取液阀、吸液和原到期等待后执行VALVE，核对ParallelDispense、实际输出、库存原值与全日志重放。故障覆盖刷盘前零发送、双阶段同步失败、UNKNOWN、8个预算/来源/内容/阶段篡改的私存及合法哈希重放拒绝、恢复拒绝旧结算。大日志精确比较使用Buffer.equals。正式恢复沿原规则将旧清洗液内容保留为候选并标记待确认，不自动恢复其可信性。

两轮内6个文件共48项关键测试通过：新增纯候选7项、执行器7项；回归滴加后置吸液纯候选8项、后置取液阀13项、添加后置排液阀纯候选5项及执行8项。第二轮仅复查恢复断言。类型检查、构建及147份契约生成通过，lint为0错误、161条警告；生产与测试分别完成只读静态审查。
