# 启动ARM端口执行器

[StartupArmExecutor](<../../src/application/tasks/startup-arm-executor.ts>)按[端口规格](<../spec/action-start-and-wait.md>)串联原预留、AT1端口、事实记录及结算；[执行类型](<../../src/application/tasks/startup-arm-execution.ts>)定义独立有限状态、错误码和请求/结果联合。[单Start服务](<service-start.md>)通过父驱动复用本执行器；任务级使能及可靠回零仍待接入。

## 刷盘与原事实

prepare从私存读取当前任务及设备，核对首动作身份、任务版本、通信代次和不同的有效提交ID。原StartupArmReservation生成双实体预留；草稿覆盖本次关联并移除旧Pico编号和成员下标。

run等待预留的Durable或AlreadyCommitted回执，复核epoch及完整已发布预留后才安装监听并派发。dispatch使用原命令、SYSTEM资源、None成员、快照及原预留ID，顺序保存登记和原终态；登记保存失败仍尝试保留原终态。票据、原监听结果及事实回执均通过后，settle使用原预留及实际Pico编号重建完整结算。

成功只回到规范Inspect，[启动父驱动](<startup-driver.md>)串联后续[检查提交](<startup-inspection-commit.md>)决定完成、交接或暂停。预留后的失败保留最后已发布值并阻塞本实例；预留未结算时，未知许可和在途单元保持。finally解除监听和清除active。

## 诊断与验证

原结构化日志的同一task/action/unit/operation关联可回答预留是否先刷盘、ARM原终态是否保存及结算引用哪条事实；status.code与原JournalDevicePolicy故障和缓冲状态定位阻塞阶段。业务事实和刷盘回执仍是发布依据。

[执行器测试](<../../tests/application/startup-arm-executor.test.ts>)通过[夹具](<../../tests/fixtures/startup-arm-executor.ts>)验证精确描述、日志顺序、两次业务sync前原值、请求隔离、主要同步故障、epoch/通信代次、未知或拒绝、幂等回执及异常清理。独立Pico Worker用DISARM和SYSTEM建立真实Unarmed前提，再执行本ARM链，显式Inspect完成并整链重放。普通夹具显式Inspect交接UV，库存、预算、液路和资源保持原值。

第二轮5个文件共61项通过：新增执行器17项、ARM私存11项、ARM纯候选10项、Inspect持久化8项及普通阀执行器15项。独立Worker完整ARM链通过；类型检查、构建及157份契约生成通过，lint为0错误、169条警告，新执行器无新增复杂度警告。只读审查未发现生产Required；审查提出的幂等回执与异常清理漏测已补齐并通过。

正式装配见[单Start服务](<service-start.md>)；M1-G2尚未完成。
