# 启动ARM与Inspect父推进

[StartupDriver](<../../src/application/tasks/startup-driver.ts>)按[父驱动规格](<../spec/action-start-and-wait.md>)复用原ARM执行器和检查提交。当前范围为已有准备复用及Unarmed建立运动许可，[单Start正式服务](<service-start.md>)显式复用该入口。任务级使能、可靠回零和混合计划仍待接入。

## 捕获与推进

[StartupDriverContext](<../../src/application/tasks/startup-driver-context.ts>)复用StartupTaskContext捕获固定首Start及规范Inspect，拥有冻结任务、设备与时间。初始task_version、动作身份及父节点须匹配。needsArm只选择同步、协议版本有效、可信false许可和无未决影响的Unarmed分支；其余状态交给原Inspect决定完成或暂停。

父实例拥有一个原StartupArmExecutor。需要ARM时分配独立节点及执行/提交身份，等待原双实体结算后重新捕获固定定义，核对任务存储版本、task_version及设备版本分别增加2。随后提交Inspect；父驱动没有自动执行后续动作的循环。

[执行类型](<../../src/application/tasks/startup-driver-execution.ts>)保留Succeeded/Paused/Rejected/Blocked联合。成功表示首Start完成，任务可结束或交接；普通及锁定暂停继续使用原检查权限。原epoch、私存和端口通信代次贯穿异步边界，null代次仅用于未同步设备的检查暂停。回执刷盘后，任务逐值匹配完整替换且设备保持本次检查基线，才返回结果。

## 诊断与验证

status.stage区分Inspect、Arm及Done，status.code保存有限阻塞原因。原生命周期记录、ARM意图/登记/终态和对应回执均沿同一任务、动作及操作关联，供核对先刷盘再派发、原终态及最终检查。父驱动不新增物理状态旁路。

[关键测试](<../../tests/application/startup-driver.test.ts>)与[夹具](<../../tests/fixtures/startup-driver.ts>)验证复用、ARM后检查、完成/交接、普通与锁定暂停、关键同步故障、原会话门禁和完整重放。独立Pico Worker经DISARM及SYSTEM获得真实Unarmed前提后，由一次父驱动完成ARM和Inspect；不声明真实硬件或完整Start准备能力。

首轮4个文件共50项通过：新增父驱动14项、原ARM执行器17项、Inspect持久化8项及启动纯检查11项。新增用例包含真实Writer上的其他调用方并发Inspect，父驱动返回StateChanged并保留外部已发布交接，不再提交自身检查。独立Worker完整父推进及日志重放通过；类型检查、构建及157份契约生成通过，lint为0错误、169条警告，新父驱动无新增复杂度警告。生产只读审查未发现确定Required，测试由主Agent核对并统一运行。

正式装配见[单Start服务](<service-start.md>)；M1-G2尚未完成。
