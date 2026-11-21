# 单Start正式服务受理

[服务驱动表](<../../src/application/service-task-drivers.ts>)按[单启动规格](<../spec/action-start-and-wait.md>)装配具体StartServiceTaskDriver。[ServiceApplication](<../../src/application/service-application.ts>)增加显式start_factory及有限公开错误映射，默认支持集合保持原值。

## 登记与后台边界

准备阶段使用原任务受理草稿及固定父身份。原Inspect候选Ready即可受理；Paused时，原StartupArmReservation只验证本次设备是否具备ARM前提。纯预检不写入、不派发、不调用工厂。未知影响及无法准备的状态在请求登记前拒绝，公开InvalidState等保持原大写技术码；后台execution_blocked仍使用有限内部码。

TaskAccepted刷盘并读回后才创建一个StartupDriver实例，带当前task_version和原动作/父节点执行一次。Succeeded不另提完成；Paused返回ServiceStartTaskCode.TaskPaused，其余失败保留原码及名额。原协调器只在后台无错误且权威任务确已终结时释放名额，同请求继续返回固定Accepted结果。

## 独立运行会话

[恢复宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)在本次双板使能及其他准备成功后，使用原串行业务提交端口、同一设备/事实策略和固定快照装配StartupDriver。正常会话在原七类末尾追加single_start，共8类；恢复阻塞仍只发布all_wait。

正式范围仅恰好一条Start。当前已准备会话可直接Inspect完成；原父驱动也支持本次Unarmed的ARM后再检查。任务级使能、可靠HOME及混合计划不由本入口补充，hardware_verified保持false。

## 验证入口

[应用测试](<../../tests/application/service-start.test.ts>)与[夹具](<../../tests/fixtures/service-start.ts>)使用独立Worker、真实策略及原受理/刷盘链，覆盖Ready、真实DISARM/SYSTEM后ARM、固定请求与跨用途名额、受理前拒绝和主要后台故障。

[正式CLI](<../../tests/service/service-run.windows.test.ts>)与[MCP验收](<../../../dsh/tests/mcp-runtime.windows.test.ts>)各通过两次新会话验证单Start完成、空预算、单次Inspect和零任务Native，重启旧任务与权威日志保持，新任务可再次执行；退出后的发布链核对全部来源库存、本次资源及液路基线。原初始化文件和凭据保持原字节。

两轮内6个文件共39项测试通过：单Start应用10项、原启动父驱动14项、原服务应用3项、单滴加应用10项、正式CLI及MCP各1项。CLI其余13项和MCP其余7项未选中。首轮类型检查、构建及157份契约生成通过；第二轮仅修正测试准备中的协议版本：阀准备后先用真实SYSTEM刷新，再执行DISARM，生产代码保持原值。类型检查与lint复核、全部10项Start应用测试通过。lint为0错误、169条警告；只读审查未发现确定Required或关键主路径漏项。

滴定、混合计划及其他M1-G2验收继续按目标推进。
