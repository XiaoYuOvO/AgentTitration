# 运行目录初始化、服务装配与诊断

管理 CLI 的帮助入口先按静态命令表解析组和命令，再处理运行目录参数。`service logs --runtime .\run --pico-id 87` 可查询无任务归零的登记、结果与补查。加 `--offline` 使用只读文件会话读取已停服务的目录。归档走既有压缩段读取器，活动服务复用与任务日志相同的持久化边界和读取租期。[管理 CLI 契约](../../../docs/spec/client-api.md#管理-cli-的帮助与运行诊断)

运行目录和启动条件见[运行目录与服务发现](<../spec/runtime-and-discovery.md>)。文件会话与目录独占的实现见[Windows 文件会话](<windows-file-session.md>)。

## 初始化与既有目录

[CLI](<../../src/cli.ts>)将初始化交给 [RuntimeInitialization](<../../src/infrastructure/runtime/initialize-runtime.ts>)。它创建或打开根目录，取得目录独占权，再判断根目录除了锁目录外是否为空。空目录先准备子目录，随后用可写文件会话保存初始配置、布局、来源数据、库存、模拟快照和凭据，再发布初始日志入口。配置和初始业务提交由[初始运行数据装配](<../../src/infrastructure/runtime/initial-runtime-bundle.ts>)生成。

既有目录走只读会话，由[初始化状态检查](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)核对配置、凭据和发布入口。结果区分已初始化与需要恢复。初始化退出顺序为关闭会话、释放目录。

本仓库的现场运行目录为 `run/`。从仓库根目录运行 `node --enable-source-maps .\dist\shared-service\src\cli.js service run --pico-field --runtime .\run`，也可执行 `run/start-shared-service.ps1`。脚本以自身所在目录定位运行数据和仓库，并启用源映射，便于通过调用栈定位 TypeScript 源文件。现场范围按[现场轴配置启用](#现场轴配置启用)更新。

## 持锁恢复与应用装配

[RuntimeService](<../../src/infrastructure/runtime/run-read-only-service.ts>)取得目录独占权，启动可写文件会话，读取并校验凭据，再将 `CredentialAuthority` 与文件会话交给应用启动器。显式只读入口装配 [ReadOnlyApplicationHost](<../../src/infrastructure/runtime/runtime-service-application.ts>)，提供诊断和既有状态查询。正常入口由 [RecoveredServiceApplicationStartup](<../../src/infrastructure/runtime/recovered-wait-application.ts>)持锁恢复权威日志。

[视觉连接](<../../src/service/vision-socket.ts>)在握手通过后订阅同一凭据实例的发布通知。凭据实例完成全部校验并替换当前版本后通知订阅者。视觉连接用握手时的用途和版本复核身份，失效时沿用既有连接关闭与失联流程，连接释放时移除订阅。关闭边界见[撤销与轮换](<../../../docs/spec/client-access.md#撤销与轮换>)。

恢复完成后，宿主按任务占用、库存占用和设备未决影响决定是否启动设备。保留占用的任务进入人工核对流程。特定配置或日志校验故障可构造只读宿主。服务启动失败时，`service run` 在标准输出提供单行 JSON 结果与错误码，异常消息进入 `message`，进程以退出码 1 结束。标准错误输出记录原始异常的调用栈及已捕获的异常链，资源清理异常单独输出。对于平台或板端返回的结构化失败，服务在判定处记录调用栈，并附上可用于定位的错误文字或状态。恢复细节见[持久化与恢复规格](<../spec/persistence-and-recovery.md>)。

宿主按[配置查询契约](<../../../docs/spec/client-api.md#http-路由>)从已校验的运行配置生成公开视图。查询读取内存中已装载的配置，磁盘上的候选修改在服务采纳前不会进入响应。

[服务宿主](<../../src/infrastructure/runtime/recovered-wait-application.ts>)装配共享写入器、保活与等待时钟、请求登记和各动作驱动。等待使用运行时钟。启动、UV、加水、添加、滴加、清洗和振荡使用模拟设备端口，滴定另需视觉端口。宿主根据装配和当前写入条件公开可用动作，[ActionRegistry](<../../src/application/actions/index.ts>)负责按任务当前动作选择驱动。任务日志查询从已刷盘边界读取权威段，每次开始读页时取当前分页默认值和上限。续页仍按游标中的边界和位置读取。

## 裸板诊断服务

以 `agent-titration service run --pico-diagnostics --runtime <目录>` 启动专用诊断宿主，以 `agent-titration service status --runtime <目录>` 查询。前台按 Ctrl+C 退出。[设备独占](../../src/infrastructure/platform/pico-ownership.ts)与固件维护工具使用同一 Win32 全局互斥对象。[诊断宿主](../../src/infrastructure/runtime/pico-diagnostic-host.ts)按配置的设备实例 ID 打开串口，通过共享 AT1 发送器握手并每隔 500 ms 查询保活。诊断服务的任务提交能力关闭。

Windows 实测在 COM9 拔下并重新插入同一 RP2040 Pico。服务实例保持一致。拔出后 Windows 枚举与通信证据均为空。插回时先观察到端口，随后新通信代次确认编号 1 的 PING，后续查询继续递增。服务与维护工具分别持锁时，另一方均报告占用；Windows 拒绝第二个串口句柄。服务正常退出后，维护工具重新取得设备独占。在线快照、USB 变化和双向互斥证据分别存于本机 `artifacts/m3-service-online.json`、`artifacts/m3-service-usb.jsonl` 和 `artifacts/m3-service-lock.json`。部署和回退验收见[固件实现状态](../../../firmware/docs/impl/README.md#部署与正常启动)。

### 裸板实验入口

为联调单独初始化运行目录，将其 `config/service.json` 的 `serial.device_instance_id` 设为 Pico 实例。启用单注射泵清洗快照并软复位到[闪存模拟模式](../../../firmware/docs/impl/README.md#模拟双板联调)，再运行 `agent-titration service run --pico-bench --runtime <目录>`。服务核对固件标识、配置版本、零接收编号、空执行槽和关闭的运动许可后，才准备模拟资源。服务状态为 `device_mode=pico_bench`、`hardware_verified=false`。任务沿用模拟计划的提交参数与库存日志。

业务连接失效后，服务按同一 Pico 重新打开串口。监测连接负责状态查询、保留结果和保活。现场[校准连接复核](../spec/workbench-calibration.md)暂停监测，用新的 SYNC 核对固件、配置和在途状态。对于已登记但缺少终态的注射泵点动，复核先查询原编号，核对完整执行和当前静止计数，再将符合条件的 `HOLD` 解除为 `UNARMED`。装配从权威日志恢复未结案发令，连接恢复后用关联原请求的持久化结果供后续查询。两板停稳与实际参考按本次回读重建，旧代次的坐标、使能和液路证据先失效。复核连接通过后切为工作连接。失败时继续监测并保留运动限制。校准点动的恢复不续跑实验任务，针筒内容仍需确认。

正式固件的裸板验收使用闪存模拟模式。编译 TypeScript 后，执行 `node scripts/m3-syringe-clean-check.mjs '<业务接口实例 ID>' complete add`。每个场景从新的模拟会话开始。脚本保存任务结果、串口报文和库存事实。使用 `host` 可在主机复核同一批场景。原双泵整机基线对应 `at-bench.1`，[整机流程验收](../../../docs/impl/hardware-acceptance.md#裸板整机实验与故障验收)记录了该组合的适用范围。[当前固件操作说明](../../../firmware/docs/impl/README.md)

### 串口仍在时的保活超时恢复

Windows 共享服务直连 COM9 上持续供电的 RP2040 Pico。板端从已部署的 `at-diag.1` 加载收发器和会话，在 RAM 中对两个指定 PING 抑制回复。共享服务只启动一次，主机记录串口打开、关闭、收发报文及服务状态。下表时间均从对应 PING 的主机写入时刻算起。离线和恢复时间取自服务状态采样。

| PING 与故障 | 配置的超时 | 首次观测离线 | 关闭 / 重开 COM9 | 重开后的 SYNC 快照 | 首次观测恢复及后续保活 |
|---|---:|---:|---:|---|---|
| 4，屏蔽登记确认和最终结果 | 750 ms | 777 ms | 1256 / 1264 ms | 上一登记编号 4 | 1329 ms，编号 5、6、7 成功 |
| 8，保留登记确认，屏蔽最终结果 | 1500 ms | 1515 ms | 2004 / 2013 ms | 上一登记编号 8 | 2068 ms，编号 9、10、11 成功 |

三次握手的 challenge 和通信代次各不相同，主机收到的 challenge 与板端记录逐项匹配。Windows 设备枚举共采样 177 次，最大间隔 63 ms，均为同一 COM9 设备实例。板端在首次 SYNC 至最后一次 PING 之间记录到重开时的 CDC 线路控制事件，USB 总线复位次数为零。两次失步均由主机等待 PING 回复超时触发。验收结束后恢复常规诊断入口，板上 17 个文件摘要与测试前一致，在线查询确认 UNARMED 和 12 个能力页。

本机 `artifacts/m3-silent-host.json` 保存串口报文和服务状态，`artifacts/m3-silent-board.json` 保存板端事件及恢复后的查询，`artifacts/m3-silent-enumeration.json` 保存 Windows 枚举采样。交叉核对结果见 `artifacts/m3-silent-acceptance.json`。

## 模拟设备准备

[RuntimeSimulatedDevice](<../../src/infrastructure/runtime/runtime-simulated-device.ts>)建立独立模拟传输和 AT1 通信，按 500 ms 维持 PING，并通过设备命令登记事实与更新投影。启动检查 UV、平台、泵和 RACK 能力与参考。[双板准备](<../../src/infrastructure/runtime/runtime-board-preparation.ts>)确认两板已停，经 RECOVER 返回 UNARMED，依次确认 B1、B2 的 ENABLE，再由设备会话建立运动许可。模拟准备随后确认 RACK 停止和液路初始状态。[参考与液路准备](<../../src/infrastructure/runtime/runtime-liquid-preparation.ts>)负责参考声明、阀状态核对和模拟液路重置。

以上命令在模拟服务会话启动时执行。实验计划中的启动动作另按[启动检查](basic-actions.md#启动检查)读取所需资源并判断就绪条件。

## 发现发布及归档

[HTTP 服务](<../../src/service/http-service.ts>)监听本机地址后，[发现发布](<../../src/infrastructure/runtime/discovery-publication.ts>)以实际端口和目录身份生成规范字节，准备同目录临时文件并调用不覆盖发布。`service.json` 是非权威服务入口。源内容由文件会话核对，收到 `published` 后宿主才开放适用的业务请求。

新实例先用[旧发现归档](<../../src/infrastructure/runtime/stale-discovery-retirement.ts>)读取现有入口，校验格式及目录身份，以原字节摘要归档至唯一的 `.stale-*` 路径。正常退出使用 `.retired-*` 归档本实例的入口。源内容失配、目标冲突和结果不确定分别保留诊断。

## 现场计划交接

服务按[AT1 PROBE 结果](../../../docs/spec/pico-protocol.md)检查板名、静止状态与前四路电机计数。B1 的第五项为未知；B2 可返回第五路计数，四路回放也可返回未知。第五项保留在板级结果，设备状态只更新已映射资源的停止观察。机构归属、位置参考和运动许可分别按现场依据判定。

在独立目录执行 `init --runtime <目录> --field-manifest <清单>`。清单的 `config`、`layout`、`catalog` 和 `snapshot` 固定初始化基线，`remaining_nl` 按来源 ID 给出整数纳升字符串、精确分数或 null，`evidence_id` 标识库存登记依据。现场初始化日志包含一个设备实体及每个已登记来源的库存实体。空目录以空来源列表、空余量对象和只有设备实体的初始化日志启动，可先校准，再登记来源。快照的 `acceptance` 按已验收资源填写证据的 SHA-256。快照摘要为去除 `content_hash` 后的规范 JSON 的 SHA-256。设备实体保存初始化时的摘要。恢复时核对设备、运行模式、运行快照结构及业务数据。同一套设备换电脑时，停止源服务后执行 `node scripts/migrate-field-runtime.mjs <源运行目录> <新交接目录>`，输入目标 USB 实例 ID。脚本在新交接目录生成 `field-manifest.json` 并初始化 `run/`。清单保存当前目录、精确库存和校准记录，初始化器用新基础快照摘要保存校准。新目录单独生成凭据。更换接线、初始归零策略或现场验收依据时使用相应的新清单和新目录。

## 现场轴配置启用

设备空闲时，停止共享服务，编辑 `run/config/service.json` 的 `devices.resources`，再启动共享服务。X、Y、Z 和 SYRINGE 支持更新 `min_position`、`max_position`、`max_delta`、`min_speed`、`max_speed` 和 `speed_raw`。清洗速度取同一文件中 actions.pre_clean、post_clean 和 standalone_clean 各自的 aspirate.speed_raw 与 syringe_dispense.speed_raw。首次编辑可省略 `devices.profile_version`，沿用初始化版本。Pico 的 `field.profile_version` 变化时在这里填入同一版号。只收紧主机范围时可保留原版号。扩大范围须受 Pico CAPS 的边界约束。更新 SYRINGE 上界后需按新配置人工对准上端。

服务加载初始化快照并按日志顺序恢复，在已恢复的布局、库存和校准上生成候选执行快照。更改须在无未完任务、库存占用和未决设备影响时启用，并通过整份快照校验、Pico SYNC 版本核对和四轴 CAPS 核对。服务以原子文件追加启用记录，记录初始化摘要、现场配置版本、轴范围及执行配置摘要，同一配置重启复用最近一条记录。通过后再提供业务操作。校准文件沿用初始化摘要定位，历史任务沿用各自的快照。启动发现不通过的条件时报告失败原因，改正配置后可用同一目录重启。

本机独立清洗清单可由 `node scripts/m3-field-clean-manifest.mjs <Windows 设备实例 ID> <验收证据文件> <清水库存 nL> <清单路径>` 生成。快照固定归零配置、两个工作位、清洗策略、称量标定和已验循环数。按[四轴现场入口](../../../firmware/docs/impl/README.md#四轴现场入口)写入交接声明后，使用完整清单初始化并执行 `service run --pico-field --runtime <目录>`。接管复核同一会话内的前后两次 PROBE、XYZ 的 HOME 参考、双 X 两侧计数、空筒和出口阀。管理端从 `start` 开始提交现场清洗计划，服务按每个已确认吸程结算库存。

主机运行 `node scripts/m3-field-host-check.mjs`，用 `cold` 检验空筒与阀位交接，用 `clean`、`clean-drop`、`clean-drift` 检验正式独立清洗准入、排液终态丢失和双 X 计数漂移。扩展模拟资源的 `complete` 和 `drop-result` 场景覆盖多资源完整计划与泵终态恢复。验收目录位于 `artifacts/m3-field-host-*`。

## 停机与存储故障

管理停机先确认无活动任务、设备在途操作、未决影响和待结算写入。退出时宿主关闭业务入口，停止时钟和 HTTP 服务，等待在途工作完成。随后归档本实例的发现入口、关闭文件会话并释放独占权。

权威写入失效时，[StorageFaultDeviceHalt](<../../src/infrastructure/runtime/runtime-storage-stop.ts>)通过受限发送许可重新取得实时系统状态，再选择有活动目标的 HALT 或 HALT 0。通信纪元变化、目标状态冲突时只能在限定次数内重新查询。[存储诊断](<../../src/infrastructure/runtime/storage-fault-diagnostics.ts>)汇总权威写入故障、未持久化停止证据和丢失计数。
