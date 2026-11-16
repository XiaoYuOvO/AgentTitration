# 启动依赖规划与就绪纯检查

[资源策略](<../../src/domain/startup-resources.ts>)按[规格](<../spec/startup-inspection.md>)使用完整 ActionType 静态表和具体浅继承类，保留具体参数关联。策略只读取固定后续动作，按稳定顺序合并参考资源：液路覆盖三轴及SYRINGE，前置或正次数后置清洗覆盖WATER，滴定增加CAMERA，UV及振荡分别增加对应资源。

## 受控捕获与规范进度

[检查上下文](<../../src/application/actions/startup-inspection-context.ts>)从固定定义生成规范Inspect。当前首动作、动作身份、资源集合和三个初始下标均逐值核对；只接受Running、无暂停/取消/在途/完成时间及预算预留0。任务、设备和时间经受控捕获，调用方引用修改不会改变本次检查。

[就绪检查](<../../src/application/actions/startup-inspection.ts>)内部使用私有StartupReadyContext，当前SYNC、通信代次、协议版本、Idle和ARM满足后，逐资源核对固定及实时能力、参考、双位置、计数来源和行程。平台、阀及双泵依赖按使用范围核对。完成进度保存当前设备、资源及适用平台版本，记录已复用的资源数及板数。

未就绪返回普通DeviceNotReady暂停，设备未决影响优先返回锁定DeviceUnknown。两者保留规范Inspect。检查不读取库存，不改变预算或物理状态；未知或非空针筒、阀输出及停止状态均保持原值，后续实际操作继续复核这些前提。

## 验证入口及范围

[纯测试](<../../tests/application/startup-inspection.test.ts>)使用[纯输入夹具](<../../tests/fixtures/startup-inspection.ts>)，通过原受理候选构建固定计划，再构造Running检查输入；没有Worker或发布链，测试结果只证明纯检查语义。

主要覆盖：

- 完整9类资源策略、零/正次数清洗、CAMERA及稳定去重顺序。
- UV、加水和清洗的可信参考复用、准确资源和板下标、依赖及预算原值。
- 任务、设备、时间和返回进度的引用隔离，以及未知或非空液路保持。
- 参考、版本、能力、SYNC和ARM不足普通暂停，设备未决影响优先锁定；非Start、非规范进度、时间、固定定义及预留错误拒绝。

两轮内4个文件共65项关键测试通过：启动纯检查11项、计划分析41项、固定计划10项、UV动作3项。首轮在类型检查阶段发现参考资源数组及测试表推断问题，显式标注既有ReferenceResource子集后，第二轮完成首次运行验证。类型检查、构建及149份契约生成通过，lint为0错误、167条警告；新增3条复杂度警告均在20上限内。生产和测试只读审查未发现确定缺陷。

StartAction、原生命令准备和持久化推进仍按后续增量接入。当前入口不注册动作，不增加服务能力；正式服务保持[七类装配](<runtime-dropwise-service.md>)。M1-G2尚未完成。
