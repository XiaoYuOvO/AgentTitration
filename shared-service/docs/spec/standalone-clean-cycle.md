# 独立清洗循环交接

## 范围与来源

[独立双泵](<standalone-clean-parallel-pump.md>)完整成功后保持 LiftAfter。尚有下一次循环时，本入口零发送推进至下一次 IntakeValve，XYZ 保持独立废液位及下针深度。原固定 cycles 的各次液路由既有独立阀、取液、等待及双泵入口承接，[末次抬针](<standalone-clean-lift-after.md>)承接最后一次 LiftAfter；父完成和服务受理另行接入。

StandaloneCleanContext 继续限定合法循环下标和固定次数。后续 IntakeValve 或 Aspirate 须恰好捕获固定清洗液来源，来源、批次、来源版本及库存身份须匹配。取液阀保留该来源依赖；取液泵重新读取库存并核对版本。首次 IntakeValve 仍要求空来源依赖。

独立 Settle、DispenseValve、ParallelDispense 入口接受当前合法循环，保持各自阶段及内容、现场和库存门禁。每次取液按实际成功结算时间保存本次等待期限；等待沿用本次已保存期限。初始定位继续限定首次循环。

## 循环上下文与单任务提交

StandaloneCleanCycleContext 通过独立父上下文限定 LiftAfter、空期限和 cycle_index+1 小于 cycle_count。共用 cleanLiftSourcesMatch 的参数收窄为实际使用的固定快照及依赖字段，使独立父进度复用同一来源检查。

共用 CleanCycleContext 的进度类型接受 Add 或 Clean，其他前后置类型和行为保持原值。独立循环适配父进度为清洗字段，复用原设备同步、空闲、许可、无未决影响、已知空针筒、两泵已知位置及停止、XYZ 废液位检查。清洗液库存唯一、已知、批次匹配、无未决影响，版本等于当前捕获依据。完整依赖须匹配当前 parallelPumpDependencyVersions。

新增 SimulationEffectOperation.CleanCycle，业务值为 clean_cycle。SimulationCleanCycleDraft 和 Record 采用 EffectCommitted，空 phase、action_result、事实与结算键，单任务替换。载荷保存设备和清洗液库存身份、预期版本及 now_ms。关联绑定任务、动作和操作 UUID，去除原生单元、通信编号和成员下标。使用完整操作校验表，加入业务草稿、记录联合和生成入口，原日志语义保持原值。

prepareStandaloneCleanCycle 增加循环下标、节点下标、任务版本和进度序号；阶段改为 IntakeValve，保留父节点、次数和空期限。只保存当前清洗液来源，依赖采用 intakeDependencyVersions。设备、库存、预算和液路保持原值，WATER 在后续双泵阶段重新捕获。

## 私存、重放与失败

专用匹配器从当前私存任务、设备和全部库存重新构造候选，设备及清洗液库存版本须匹配载荷，全部任务无在途。逐项比较完整草稿，仅接受非末次合法交接。BusinessCommitState 的领域检查接入该匹配器，重放采用同一闭合校验及匹配器，使用记录时间重算。

同步成功后发布任务，同内容重试返回原回执。同步前保留原 LiftAfter；同步失败保持原发布状态。篡改循环、次数、来源或阶段拒绝。正式恢复中断任务，恢复后的实体拒绝旧循环候选。末次 LiftAfter 不再交接循环。

## 验证

独立 Pico Worker 实际串联两次完整取液、原期限等待、排液阀和 PAR，覆盖共享及独立来源。每次循环 1 ml 针筒清洗液及 157500 nl WATER，保留其他 1/3 nl 占用，第二次成功仍处于末次 LiftAfter。核对循环提交零发送、完整来源依赖切换、两次本地期限及完整重放。

主要路径覆盖末次拒绝、清洗库存版本失配、两阶段作用后的库存累计量、循环或下一阶段篡改在私存及合法哈希重放中拒绝、同内容去重、同步前可见性、同步失败及正式恢复后旧提交拒绝。回归前后置循环和独立取液、等待与双泵主路径。

执行类型检查、构建及 Schema 生成和 lint，关键测试按文件执行，从第 1 轮计数，最多 3 轮。遵守[项目约定](<../../../AGENTS.md#功能交付与验证>)，方案单独提交后编码。
