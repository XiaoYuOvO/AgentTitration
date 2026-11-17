# 启动ARM业务提交及原预留重放

[ARM业务规格](<../spec/startup-arm-commit.md>)已将纯候选接入原子发布和重放。本模块使用内存日志验证持久化语义；[端口执行器](<startup-arm-executor.md>)接入实际派发，正式Start服务按后续增量接入。

## 闭合草稿与验证

[公共类型](<../../../contracts/src/startup-lifecycle-commit.ts>)保留原Inspect变体，新增ReserveArm与SettleArm：严格Task/Device替换、单结算键、空或单事实引用。ARM关联绑定task/action/unit/operation及通信代次，结算追加Pico编号。成员下标被移除，预留不携带Pico编号。

[草稿构造](<../../src/application/tasks/startup-arm-commit.ts>)以EffectCommitPhase完整静态表选择具体构造类，使用原[双实体候选](<startup-arm-transition.md>)，按具体Schema校验并冻结输出。提交与日志采用[三项operation验证表](<../../src/infrastructure/persistence/startup-lifecycle-validation.ts>)；原StartupLifecycleCommitted重放处理器继续复用。

## 原预留与当前私存

[StartupLifecycleLedger](<../../src/infrastructure/persistence/business-startup-lifecycle-ledger.ts>)拥有冻结的原预留草稿、原任务/设备、回执及已用键。ReserveArm从当前私存重建候选，检查实际task/action和通信代次；有任务在途单元时拒绝。只有刷盘发布才登记索引，fork复制独立数据。

SettleArm从原预留重建单元，再由[原事实匹配器](<../../src/infrastructure/persistence/reserved-effect-facts.ts>)核对顺序、实例、代次、编号、单元描述、成员、SYSTEM资源、快照哈希及预留提交关联。原候选使用私存事实和当前双实体计算成功结果，与完整草稿逐值比较；节点采用原预留值，调用方不能替换物理结果或节点。

[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)在原Startup门禁调用ledger，并在同步发布时登记。普通结算键和启动键共同检查，两个领域均不能重用已消费键；原domainConflict和publish不增加类型分支。

## 发布、恢复与验证

预留及结算均在刷盘后发布双实体；同内容同commit重用原回执，失败保留最后发布值并冻结。重放通过同一原预留及事实门禁，结构和哈希合法的篡改仍拒绝。恢复后的Interrupted与未知许可继续阻塞旧结算。

[持久化测试](<../../tests/persistence/startup-arm-commit.test.ts>)使用[内存夹具](<../../tests/fixtures/startup-arm-commit.ts>)构造初始化、受理、预留及精确三事实链；不调用Native端口。关键范围为同步前原值、原子发布、幂等、完整重放/fork、篡改及正式恢复门禁。

第三轮5个Vitest文件共38项通过：新增私存11项、纯ARM候选10项、Inspect持久化8项、ARM投影8项及真实文件模拟日志重放1项。另有2项Schema汇总生成回归通过。类型检查、构建及157份契约生成通过；lint为0错误、169条警告，原领域门禁及发布复杂度保持。生产、接入和测试只读审查未发现确定Required问题。

[Schema汇总生成](<../../../docs/impl/schema-index-generation.md>)按单根写入，保持公开内容和格式。正式服务保持[七类能力](<runtime-dropwise-service.md>)，M1-G2尚未完成。
