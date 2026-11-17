# 当前集成状态

M1-G0 与[M1-G1](<m1-g1-acceptance.md>)已通过。CLI/MCP 均可完成等待与单次添加，查询任务及权威日志，并在服务重启后重新读取旧记录。正式独立服务支持等待、单 UV、单加水、单添加、[单振荡](<../../shared-service/docs/impl/runtime-shake-service.md>)、[单独立清洗](<../../shared-service/docs/impl/runtime-clean-service.md>)、[单滴加](<../../shared-service/docs/impl/runtime-dropwise-service.md>)及[单Start](<../../shared-service/docs/impl/service-start.md>)。等待与单 UV 的人工代码审阅已完成。公共契约已包含 9 类动作进度、设备执行单元及模拟任务、库存、设备与液路模型。枚举与静态分派、Axis、执行上下文及原生内存登记四项审阅改动已完成，代码入口见[领域对象与执行上下文实现](<../../shared-service/docs/impl/domain-objects-and-contexts.md>)。

模拟快照已串联结构、哈希与语义校验。计划静态分析覆盖 9 类动作的数值、引用与累计容量。完整项目预检固定项目版本、模型标签和批次浓度。全等待受理候选保存原计划与独立空资源包。调用方在刷盘后取得任务实体。

完整资源候选已装入 5 类液体预算，保留请求纳升和标定身份。文件 Worker 支持创建、追加和同步。[受控目录准备](<../../shared-service/docs/impl/directory-preparation.md>)已接入原根与父句柄。文件会话排空并正常退出后，运行目录才可释放。

[只读日志重放](<../../shared-service/docs/impl/journal-replay.md>)和[有界段读取](<../../shared-service/docs/impl/journal-reader.md>)重建已确认业务状态。[发布入口装配](<../../shared-service/docs/impl/journal-publication.md>)已验证初始空基线与连续段。[恢复候选](<../../shared-service/docs/impl/recovery-state.md>)保存任务中断、旧物理状态与未知预留的转换。[恢复提交](<../../shared-service/docs/impl/recovery-commit.md>)已接入身份、前驱与业务匹配。[状态交接](<../../shared-service/docs/impl/recovery-handoff.md>)已将实体和完整索引装入新段写入器，并通过真实 Worker 恢复与重建。[连续发布链读取](<../../shared-service/docs/impl/publication-chain.md>)已接入日志装配。[下一记录候选](<../../shared-service/docs/impl/tail-isolation.md#新代次与发布候选>)已接入真实来源与整链预核对。[统一发布协调器](<../../shared-service/docs/impl/complete-publication.md>)已通过真实 Worker 的正常换代与尾隔离恢复交接。[恢复装配](<../../shared-service/docs/impl/runtime-recovery.md>)已协调配置校验、换代、维护记录和完整状态恢复提交。[独立等待服务](<../../shared-service/docs/impl/wait-service-run.md>)已接入可写恢复。[新鲜设备状态提交](<../../shared-service/docs/impl/device-state-commit.md>)已接入原队列与重放。[独立模拟 UV 服务](<../../shared-service/docs/impl/runtime-uv-service.md>)已接入本次设备准备与 UV 驱动。非零基线装载仍待接入。

AT1 唯一发送器已接入独立模拟 Pico 字节 Worker。真实文件日志的刷盘回执控制发送许可。UV 有限运动期间可查询，登记和观测保存到日志。[阀控制](<../../shared-service/docs/impl/simulated-valve.md>)已接入版本、稳定等待和原始事实重读。2 项真实日志集成测试通过。同步失败注入后，普通请求保持未提交，受限 PING 继续。

单 UV 任务已串联三实体预留、真实刷盘、模拟设备运动与原子结算。2 项真实文件 Worker 与模拟 Pico 集成测试通过。结算同步失败时，任务、设备和库存保持预留状态，执行器阻塞后续执行。

[完整加水驱动](<../../shared-service/docs/impl/water-driver.md>)已串联余液复用、按需取液、容量分批和父完成。独立模拟 Pico 与完整日志重放通过，关键验证共 7 个文件、97 项测试。[单加水服务受理](<../../shared-service/docs/impl/service-water.md>)已接入显式工厂和首次批次原子启动。[正式运行会话](<../../shared-service/docs/impl/runtime-water-service.md>)已接入本次平台、针筒和阀准备，显式空针筒声明刷盘后开放单加水。

父句柄相对改名、硬链接和 POSIX 替换原语已通过真实验证。替换使用允许 DELETE 共享的只读旧目标句柄，验证限于独占测试目录。不覆盖发布已接入真实 Worker。完整替换仍依赖旧目标名称绑定。权威恢复采用[连续发布记录](<../../shared-service/docs/spec/publication-chain.md>)。发布协调器已通过真实 Worker 验证，独立等待服务已接入恢复门禁。

应用协调器已统一去重与跨用途实验名额。创建任务刷盘后返回固定受理结果，后台继续执行，查询读取已提交状态。2 项应用功能和 2 项真实 HTTP/CLI 功能通过，类型检查、构建与依赖边界检查通过。

[CLI 初始化](<../../shared-service/docs/impl/runtime-initialization.md>)已接入配置、凭据和首次日志。[独立模拟服务](<../../shared-service/docs/impl/runtime-uv-service.md>)提供认证查询、等待、单 UV、[单加水](<../../shared-service/docs/impl/runtime-water-service.md>)、[单添加](<../../shared-service/docs/impl/runtime-add-service.md>)、[单振荡](<../../shared-service/docs/impl/runtime-shake-service.md>)、[单独立清洗](<../../shared-service/docs/impl/runtime-clean-service.md>)、[单滴加](<../../shared-service/docs/impl/runtime-dropwise-service.md>)及[单Start](<../../shared-service/docs/impl/service-start.md>)，并保留恢复后的名额门禁。添加已支持[多批次取排液](<../../shared-service/docs/impl/add-multiple-batches.md>)及[前置多循环](<../../shared-service/docs/impl/pre-clean-cycle.md>)。MCP 已接入预览、模拟提交、任务与请求查询及服务诊断。[正式服务集成](<../../dsh/docs/impl/mcp-runtime-acceptance.md>)覆盖这8类动作、客户端退出与服务重启。工具入口见[MCP 实现状态](<../../dsh/docs/impl/README.md>)。任务级完整Start、滴定、混合计划、模拟视觉及停止与恢复收尾、包验收继续按 M1-G2 推进。各组件当前状态分别见：

- [DSH 插件实现状态](<../../dsh/docs/impl/README.md>)。
- [共享服务实现状态](<../../shared-service/docs/impl/README.md>)。
- [固件实现状态](<../../firmware/docs/impl/README.md>)。

[系统架构](<../spec/architecture.md>)、[AT1 协议](<../spec/pico-protocol.md>)与[执行时序](<../spec/pico-execution-sequences.md>)是当前集成契约。跨组件联调、兼容性和安装验收结果在完成后写入本层。

前期验证代码位于[只读参考项目](<H:/PythonProject/llw_mcp/>)。该证据不代表当前分支已完成集成或实机验收。
