# 启动ARM纯预留与成功结算

[启动ARM规格](<../spec/startup-arm-transition.md>)已实现任务、设备双实体候选。当前接口保持纯候选职责，[ARM业务提交](<startup-arm-commit.md>)负责闭合草稿、私存重算及刷盘发布，[端口执行器](<startup-arm-executor.md>)负责实际派发。正式Start服务按后续增量接入。

## 共享捕获与预留

[StartupTaskContext](<../../src/application/tasks/startup-task-context.ts>)从原检查提交提取Accepted/Running、首Start、规范Inspect、零预算及时间保证，冻结原任务与候选Running。[原检查提交](<startup-inspection-commit.md>)复用同一捕获，完成、交接和暂停规则保持原值。

[StartupArmReservation](<../../src/application/tasks/startup-arm-transition.ts>)以私有构造器保存捕获基线、显式ARM单元和预留候选。单元绑定固定profile_version、当前协议版本及SYSTEM范围，member为Task/None并保持液路。ARM不要求提前建立全部参考。

预留同时表达任务开始、Arm阶段、pending和完整在途单元。设备许可转未知并保留原false候选，mode及协议版本置空；原资源、能力和液路保持。双实体存储版本及相应任务/设备版本增加，预算原值保持。

## 结算与再次检查

成功结算要求当前双实体逐值等于预留替换，时间合法，事实与回执事件身份一致，并匹配本单元、实例、通信代次及请求编号。闭合ARM证据和原命令匹配继续核对OK/F/SW/Idle及版本增长。

[原ARM许可投影](<arm-state-commit.md>)使用预留前物理基线和当前存储版本重算新设备。任务清除在途并回到规范Inspect；原开始时间、资源/板计数及预算保持，下一次检查根据当前设备完成或暂停。失败或UNKNOWN保持预留候选原值，由后续执行边界处理锁定。

## 验证入口

[应用测试](<../../tests/application/startup-arm-transition.test.ts>)使用[纯对象夹具](<../../tests/fixtures/startup-arm-transition.ts>)构造输入、绑定、已保存事实形状和回执。覆盖共享捕获、准确预留、成功投影、原检查衔接、缺参考暂停、主要前提/身份/事实错误、引用隔离及液路原值。

两轮内5个文件共44项通过：新增候选10项、原检查候选7项、检查持久化8项、ARM投影8项及纯检查11项。类型检查、构建及151份契约生成通过；lint为0错误、169条警告，原复杂度12的捕获函数随共享提取移动，警告总数保持。生产及基线只读审查未发现确定Required问题，测试经主Agent静态核对和实际运行。

本模块测试只验证纯候选，私存及重放结果见[ARM业务提交](<startup-arm-commit.md#发布恢复与验证>)，实际端口链见[ARM执行器](<startup-arm-executor.md>)。正式服务保持[七类能力](<runtime-dropwise-service.md>)。
