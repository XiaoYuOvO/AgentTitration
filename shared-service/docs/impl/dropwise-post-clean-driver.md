# 滴加后置连续驱动与父装配实现

本实现遵守[连续驱动规格](<../spec/dropwise-post-clean-driver.md>)及[完整滴加规格](<../spec/dropwise-driver.md>)。后置子驱动复用原清洗核心，父驱动在正次数液路Done后才提交Complete，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。

## 具体范围与核心复用

[DropwisePostCleanDriver](<../../src/application/tasks/dropwise-post-clean-driver.ts>)浅继承CleanDriver<ActionType.Dropwise>，通过[Scope](<../../src/application/tasks/dropwise-post-clean-driver-scope.ts>)固定装配原滴加定位、查询、阀、吸液、等待、PAR及末次抬针执行器。核心只扩充具体ActionType.Dropwise泛型，原发送、版本、等待和失败循环保持。

[当前上下文](<../../src/application/tasks/dropwise-post-clean-driver-context.ts>)的完整CleanStage读取器表按具体阶段使用原领域捕获，初始只接受Inspect或Settle，绑定动作及清洗子节点，后续读回复用固定定义。Done通过原DropwiseCompletionContext检查末次、安全位置和精确空内容。

[阶段表](<../../src/application/tasks/dropwise-post-clean-driver-stages.ts>)由原createCleanStages构造；LiftAfter子类仅在非末次提交原循环交接，末次沿定位核心。清洗液当前库存、刷盘结果和代次均在本次交接前复核。成功返回未完成父PostClean及清洗Done、末次定位关联，不自行完成父动作。

## 父驱动装配与期限

[DropwiseDriverContext](<../../src/application/tasks/dropwise-driver-context.ts>)接受正次数，保留初始Inspect和Dispense/Pump等待点，并增加PostClean/Settle安全等待点。取排液子请求使用传输节点，清洗子请求使用清洗节点，父动作身份保持。

[父阶段表](<../../src/application/tasks/dropwise-driver-stages.ts>)只在最终实际批次已送满且正次数时生成clean_node_id，非最终批次或零次保持null。PostClean调用后置子驱动，原Waiting期限直接返回父调用；Done后再提交原两实体Complete。[运行时](<../../src/application/tasks/dropwise-driver-runtime.ts>)核对每次返回任务及成功版本推进，有限失败联合保留原清洗错误码。

父子跨等待保留固定定义及存储/通信代次。提前调用保持0日志、0提交、0发送；新实例从受控Settle接管。原BatchFinish的非空余液及预算前提保持，驱动不新增排余液操作。

## 关键验证

[子驱动测试](<../../tests/application/dropwise-post-clean-driver.test.ts>)通过[真实10份夹具](<../../tests/fixtures/dropwise-post-clean-driver.ts>)进入PostClean/Inspect，覆盖2循环、原期限提前1ms只读、新实例接管、Done及caller Complete、定位关联、完整库存及重放。合并测试身份/版本、忙碌、刷盘前旧值及请求/快照引用隔离；循环提交失败及等待跨代次须阻断后续发送。

[父装配测试](<../../tests/application/dropwise-driver-post-clean.test.ts>)从Accepted精确空内容实际补取23步，再运行10份及2次清洗。共用/独立来源分别核对575nl药品、10000000nl清洗液及3500000nl WATER，包含9次份间等待和2次清洗等待、末动作或后续Wait交接、完整完成事件及重放。UNKNOWN PAR保留WATER占用及未知状态，阻断后续循环、抬针和Complete。

[原父夹具](<../../tests/fixtures/dropwise-driver.ts>)仅新增可选播种前WATER参考和来源绑定/hash配置，旧575.5nl内容、针筒100及零清洗默认保持。大Buffer均使用equals，零副作用窗口暂停并等待心跳结束，全部运行夹具finally关闭。

两轮内8个文件共71项关键测试通过：新增后置子驱动5项、父装配3项；回归零清洗完整滴加14项、添加后置驱动13项、前置驱动10项、独立清洗驱动10项、滴加循环交接5项及末次抬针11项。首轮修正Scope的查询执行器导入路径，第二轮完成全部运行验证，其他生产逻辑保持。

类型检查、构建及149份契约生成通过，lint为0错误、164条警告。生产和测试分别完成只读静态审查，未发现确定缺陷；新父Settle复用原无条件代次保护，直接注入代次变化由子Settle及旧父Dispense回归覆盖。
