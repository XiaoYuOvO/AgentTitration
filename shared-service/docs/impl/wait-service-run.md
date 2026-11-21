# 恢复后的独立软件等待服务

CLI 的 service run 调用[runService](<../../src/infrastructure/runtime/run-read-only-service.ts>)。服务先恢复日志，再提供软件等待和已提交状态查询。行为遵守[等待服务规格](<../spec/runtime-and-discovery.md>)。

## 应用装配与能力

[应用生命周期](<../../src/infrastructure/runtime/runtime-service-application.ts>)由具体启动类提供。显式只读 API 和恢复 API 共用目录、HTTP 与发现清理流程。

[恢复应用](<../../src/infrastructure/runtime/recovered-wait-application.ts>)复用恢复返回的配置、快照、授权器和写入器。写入器从完整私存状态返回未结束任务 ID。interrupted 继续占用名额。应用只驱动本次新受理任务。

ServiceApplication 在构造时复制支持计划集合。无恢复阻塞时，宿主按[独立模拟服务](<runtime-uv-service.md>)和[液路准备](<runtime-water-service.md>)装配设备，支持 all_wait、single_uv、single_water。存在未结束任务、设备未决影响或库存占用、未决影响时，宿主跳过设备准备，仅声明 all_wait。等待动作使用恢复后的未知设备状态即可执行。

发现发布确认后，应用 activate 才开放提交。存储故障或停止时，提交门禁关闭。认证查询继续投影已发布状态。

## 诊断与退出

配置或日志的数据验证失败时，服务提供原只读诊断。平台读写、关闭或恢复发布失败时，服务停止启动。恢复故障保留在内部 diagnostic，CLI 只输出固定结果。

[等待时钟](<../../src/infrastructure/runtime/runtime-wait-clock.ts>)保存本次退出信号。停止先关闭提交，再中止 sleep，移除定时器与监听器。旧任务保持最后已刷盘状态，下次恢复转为 interrupted。

服务随后关闭 HTTP，等待应用 drain。宿主完成[模拟设备关闭](<runtime-uv-service.md#退出与失败>)后，服务撤销发现、排空文件会话并释放目录。长等待的剩余期限不阻塞进程退出。管理 service stop 仍待接入。

## 验证入口

[真实 CLI 验证](<../../tests/service/service-run.windows.test.ts>)覆盖等待与单 UV 提交完成、任务和请求查询，以及长等待退出后的重启中断。重启后旧任务继续占用名额。目录竞争、旧发现退役、无效凭据和损坏数据诊断继续回归。

[应用验证](<../../tests/application/service-application.test.ts>)确认外部修改支持集合不能开放 UV。原等待和 UV 驱动继续验证。[恢复验证](<../../tests/service/runtime-recovery.windows.test.ts>)继续检查日志换代与故障停止。

当前验证结果见[独立模拟 UV 服务](<runtime-uv-service.md>)。
