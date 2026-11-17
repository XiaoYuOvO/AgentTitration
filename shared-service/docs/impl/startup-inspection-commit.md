# 启动检查原子发布与重放

[启动检查提交规格](<../spec/startup-inspection-commit.md>)已接入模拟日志。当前入口只完成可信设备复用、准备不足暂停及其持久化；[ARM端口执行](<startup-arm-executor.md>)准备运动许可后再调用本提交。使能、可靠回零及正式Start服务按后续增量接入。

## 候选与闭合类型

[提交类型](<../../../contracts/src/startup-lifecycle-commit.ts>)以独立StartupLifecycleCommitted事件保存单Task替换，operation固定为Inspect。完成结果限定为Start/Done，evidence_ids为空；原生执行关联、输入事件和结算键均为空。结果依赖来自当前持久设备，设备、库存和预算原值保持。

[原子候选](<../../src/application/tasks/startup-inspection-commit.ts>)通过[共享任务捕获](<../../src/application/tasks/startup-task-context.ts>)恢复规范Inspect，核对首动作、入口状态、预算零占用及时间顺序，再调用原[纯检查](<startup-inspection.md>)。该捕获也供[ARM任务候选](<startup-arm-transition.md>)复用。

- Accepted同时建立开始时间与检查结果。
- Running复用原开始时间和空或规范Inspect。
- 单Start成功保存Done并结束任务；存在后续动作则交接下标1及空进度，完成结果仍保存Start/Done。
- 未就绪保存普通暂停和Resume/Cancel；设备未决影响保存锁定暂停和Cancel/Reconcile。两者保持Inspect。

任务存储版本、task_version各增加1；动作下标或进度变化才增加progress_seq。候选经具体Schema校验并深度冻结，调用方引用变化不影响已准备结果。

## 私存与重放

[领域匹配器](<../../src/infrastructure/persistence/business-startup-inspection-matching.ts>)读取当前私存任务与指定设备，核对设备存储版本，以同一候选函数重新计算并逐值比较完整提交。任务阶段、资源下标与依赖、完成结果、暂停权限及预算均受该比较约束。

[业务门禁](<../../src/infrastructure/persistence/business-commit-state.ts>)在原发布链中调用匹配器。记录刷盘后才发布任务替换；同内容同commit重试复用原回执。具体提交验证器、日志验证器和重放处理器均采用装配期静态表，重放经过同一领域门禁。结构和哈希合法的篡改仍拒绝，正式恢复后的Interrupted也不能由调整版本的旧草稿继续。

## 验证入口

[应用测试](<../../tests/application/startup-inspection-commit.test.ts>)与[持久化测试](<../../tests/persistence/startup-inspection-commit.test.ts>)共15项，使用[纯内存日志夹具](<../../tests/fixtures/startup-inspection-commit.ts>)及正规受理候选。设备依据与库存声明在初始化前统一，缺能力及未决影响也在初始化前注入；没有真实Worker或Native执行链。

主要覆盖完成/交接、Running复用、两类暂停、引用隔离、同步前原值、刷盘/幂等/完整重放、同步故障冻结、五类合法结构篡改及Interrupted恢复门禁。本地任务模式保持未支持语义。

首轮6个文件共43项通过：新增应用7项、持久化8项，原启动纯检查11项、滴加检查候选7项、滴加检查持久化9项及模拟日志重放1项。类型检查、构建和151份契约生成通过；lint为0错误、169条警告，新增候选函数复杂度12/13，原领域门禁为20，均在硬上限内。生产、接入和测试只读审查未发现确定缺陷或本增量主路径关键遗漏。

正式服务继续保持[七类装配](<runtime-dropwise-service.md>)。M1-G2尚未完成。
