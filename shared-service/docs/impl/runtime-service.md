# 运行目录初始化、服务装配与诊断

运行目录和启动条件见[运行目录与服务发现](<../spec/runtime-and-discovery.md>)。文件会话与目录独占的实现见[Windows 文件会话](<windows-file-session.md>)。

## 初始化与既有目录

[CLI](<../../src/cli.ts>)将初始化交给 [RuntimeInitialization](<../../src/infrastructure/runtime/initialize-runtime.ts>)。它创建或打开根目录，取得目录独占权，再判断根目录除了锁目录外是否为空。空目录先准备子目录，随后用可写文件会话保存初始配置、布局、来源数据、库存、模拟快照和凭据，再发布初始日志入口。配置和初始业务提交由[初始运行数据装配](<../../src/infrastructure/runtime/initial-runtime-bundle.ts>)生成。

既有目录走只读会话，由[初始化状态检查](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)核对配置、凭据和发布入口。结果区分已初始化与需要恢复。初始化退出顺序为关闭会话、释放目录。

## 持锁恢复与应用装配

[RuntimeService](<../../src/infrastructure/runtime/run-read-only-service.ts>)取得目录独占权，启动可写文件会话，读取并校验凭据，再将 `CredentialAuthority` 与文件会话交给应用启动器。显式只读入口装配 [ReadOnlyApplicationHost](<../../src/infrastructure/runtime/runtime-service-application.ts>)，提供诊断和既有状态查询。正常入口由 [RecoveredServiceApplicationStartup](<../../src/infrastructure/runtime/recovered-wait-application.ts>)持锁恢复权威日志。

[视觉连接](<../../src/service/vision-socket.ts>)在握手通过后订阅同一凭据实例的发布通知。凭据实例完成全部校验并替换当前版本后通知订阅者。视觉连接用握手时的用途和版本复核身份，失效时沿用既有连接关闭与失联流程，连接释放时移除订阅。关闭边界见[撤销与轮换](<../../../docs/spec/client-access.md#撤销与轮换>)。

恢复完成后，宿主按任务占用、库存占用和设备未决影响决定是否启动模拟设备。保留占用的任务进入人工核对流程。特定配置或日志校验故障可构造只读宿主，文件读写或关闭出现无法确认的故障时，启动返回失败及原始诊断。恢复细节见[持久化与恢复规格](<../spec/persistence-and-recovery.md>)。

宿主按[配置查询契约](<../../../docs/spec/client-api.md#http-路由>)从已校验的运行配置生成公开视图。查询读取内存中已装载的配置，磁盘上的候选修改在服务采纳前不会进入响应。

[服务宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)装配共享写入器、保活与等待时钟、请求登记和各动作驱动。等待使用运行时钟。启动、UV、加水、添加、滴加、清洗和振荡使用模拟设备端口，滴定另需视觉端口。宿主根据装配和当前写入条件公开可用动作，[ActionRegistry](<../../src/application/actions/index.ts>)负责按任务当前动作选择驱动。任务日志查询从已刷盘边界读取权威段，每次开始读页时取当前分页默认值和上限。续页仍按游标中的边界和位置读取。

## 裸板诊断服务

以 `agent-titration service run --pico-diagnostics --runtime <目录>` 启动专用诊断宿主，以 `agent-titration service status --runtime <目录>` 查询。前台按 Ctrl+C 退出。[设备独占](../../src/infrastructure/platform/pico-ownership.ts)与固件维护工具使用同一 Win32 全局互斥对象。[诊断宿主](../../src/infrastructure/runtime/pico-diagnostic-host.ts)按配置的设备实例 ID 打开串口，通过共享 AT1 发送器握手并每隔 500 ms 查询保活。诊断服务的任务提交能力关闭。

Windows 实测在 COM9 拔下并重新插入同一 RP2040 Pico。服务实例保持一致。拔出后 Windows 枚举与通信证据均为空。插回时先观察到端口，随后新通信代次确认编号 1 的 PING，后续查询继续递增。服务与维护工具分别持锁时，另一方均报告占用；Windows 拒绝第二个串口句柄。服务正常退出后，维护工具重新取得设备独占。在线快照、USB 变化和双向互斥证据分别存于本机 `artifacts/m3-service-online.json`、`artifacts/m3-service-usb.jsonl` 和 `artifacts/m3-service-lock.json`。部署和回退验收见[固件实现状态](../../../firmware/docs/impl/README.md#部署与正常启动)。

## 模拟设备准备

[RuntimeSimulatedDevice](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)建立独立模拟传输和 AT1 通信，按 500 ms 维持 PING，并通过设备命令登记事实与更新投影。启动检查 UV、平台、泵和 RACK 能力与参考。[双板准备](<../../src/infrastructure/runtime/runtime-board-preparation.ts>)确认两板已停，经 RECOVER 返回 UNARMED，依次确认 B1、B2 的 ENABLE，再由设备会话建立运动许可。模拟准备随后确认 RACK 停止和液路初始状态。[参考与液路准备](<../../src/infrastructure/runtime/runtime-liquid-preparation.ts>)负责参考声明、阀状态核对和模拟液路重置。

以上命令在模拟服务会话启动时执行。实验计划中的启动动作另按[启动检查](basic-actions.md#启动检查)读取所需资源并判断就绪条件。

## 发现发布及归档

[HTTP 服务](<../../src/service/http-service.ts>)监听本机地址后，[发现发布](<../../src/infrastructure/runtime/discovery-publication.ts>)以实际端口和目录身份生成规范字节，准备同目录临时文件并调用不覆盖发布。`service.json` 是非权威服务入口。源内容由文件会话核对，收到 `published` 后宿主才开放适用的业务请求。

新实例先用[旧发现归档](<../../src/infrastructure/runtime/stale-discovery-retirement.ts>)读取现有入口，校验格式及目录身份，以原字节摘要归档至唯一的 `.stale-*` 路径。正常退出使用 `.retired-*` 归档本实例的入口。源内容失配、目标冲突和结果不确定分别保留诊断。

## 停机与存储故障

管理停机先确认无活动任务、设备在途操作、未决影响和待结算写入。退出时宿主关闭业务入口，停止时钟和 HTTP 服务，等待在途工作完成。随后归档本实例的发现入口、关闭文件会话并释放独占权。

权威写入失效时，[StorageFaultDeviceHalt](<../../src/infrastructure/runtime/runtime-storage-stop.ts>)通过受限发送许可重新取得实时系统状态，再选择有活动目标的 HALT 或 HALT 0。通信纪元变化、目标状态冲突时只能在限定次数内重新查询。[存储诊断](<../../src/infrastructure/runtime/storage-fault-diagnostics.ts>)汇总权威写入故障、未持久化停止证据和丢失计数。
