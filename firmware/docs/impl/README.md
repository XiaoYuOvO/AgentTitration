# Pico 固件与维护工具

同一份固件从闪存运行。管理接口供 MicroPython 文件管理器使用，业务接口运行 AT1 或厂商协议直通。在本次 Windows 裸板上，两个接口分别是 COM9 和 COM10。其他机器和 USB 口须重新枚举。[模式规格](../spec/firmware-rewrite-plan.md)

## 部署与正常启动

在仓库根目录用 Python 3.10 以上版本安装工具依赖。构建命令读取指定 Git 提交，部署命令先保存新备份，再核对目标、上传和回读。将命令中的目录和端口替换为实际值，备份文件名应为新路径。

```powershell
python -m pip install -r firmware/tools/requirements.txt
python firmware/tools/image.py artifacts/at-runtime.zip --revision HEAD
python firmware/tools/image.py artifacts/at-runtime.zip
python firmware/tools/deploy.py --port COM9 --backup artifacts/m3-backups/before-install.zip artifacts/at-runtime.zip
```

包内默认模式为 `simulation`。一次部署后，结束当前任务，确认设备停稳，在 Thonny 的设备文件视图中修改 `/config/runtime.json` 并保存，再从普通 REPL 执行 Ctrl+D。文件内容例如 `{"schema_version":1,"mode":"passthrough"}`。命令行可用 `python firmware/tools/file_manager.py --port COM9 passthrough` 完成同一操作。合法模式还有 `simulation` 和 `field`。配置损坏时从管理口修复后软复位。远程用户须能访问管理口或在 Pico 所在的电脑修改文件。[配置模板](../../config/runtime.json)

## 模拟双板联调

`main.py` 选择模式。`runtime.py` 将时钟、板总线和阀注入同一 AT1 会话。模拟驱动从厂商请求生成回包，现场驱动打开 UART0、UART1，首次设置阀输出时才创建 PWM。业务命令在装配时按操作码注册。运动、控制和查询共用收发循环，允许在等待控制板时处理保活和停止。[装配入口](../../main.py) · [会话](../../at1/session.py) · [设备事务](../../devices/operations.py)

主机运行 `python -B -m unittest discover -s firmware/tests -v`。编译 TypeScript 后，运行 `node scripts/m3-syringe-clean-check.mjs host complete add` 核对单泵添加前后清洗。可将场景换为 `cancel`、`drop-result` 或 `reopen`。裸板运行同一脚本，将 `host` 换为业务接口的 Windows 设备实例 ID，每个独立场景从刚软复位的模拟模式开始。

两板均确认停止时，HALT 可以返回 OK。原运动量仍须通过运动轴参考、起止计数及其他相关通道计数核对；数量未知时，原运动结果保留 UNKNOWN，设备进入 FAULT。单泵 ABORT 的计数或参考异常会撤销运动许可并升级双板停止。XY 横移和 XY 归零在发令前读取 B1 当前状态，Z 实际计数与安全高度参考冲突时清除该参考。[停止控制结果表](../../../docs/spec/at1-engineering.md)

## 复位与通信同步

业务口重开后须重新 SYNC。同次运行保留请求编号和未核实的结果。解释器软复位启动新会话，服务保留旧会话的未知影响。对仅接 USB 的裸板运行 `python firmware/tools/check_modes.py --serial-number <Pico序列号>`，可核对损坏配置修复、三模式、重开、主机暂停读取、片内模拟对端的双板前缀和可用堆。工具结束时恢复模拟模式。[USB 验收工具](../../tools/check_modes.py)

## 控制板 UART 采样

直通模式在同一个业务口接受 `B1:` 和 `B2:`。例如输入 `B2:#ALLPulse,1,0*E8` 加换行即可查询 B2 计数。命令行也可执行 `python firmware/tools/passthrough.py --port COM10 B2 ALLPulse,1,0`。工具计算厂商校验码，显示板号与板端原始回包。直通请求超时或端口重开后，显式 STOP 仍会发送。旧帧只按回显排出；新旧 STOP 相同且无法区分时返回 `STOP_UNCONFIRMED`。可用独立的状态或计数查询复核停机。AT1 现场模式的停机采样使用 `python firmware/tools/sampling.py --port COM10`。[原始帧路由](../../transport/bridge.py) · [现场 B2 样本](../../tests/fixtures/b2-syringe-rinse.jsonl)

### 注射泵速度采样

共享服务退出且 Pico 已配置现场模式后，用 [pump_speed_capture.py](../../tools/pump_speed_capture.py) 采集一个取液或排液行程。工具独占 Windows 上的管理口和业务口，按 Pico 硬件序列号核对设备。`start`、`minimum` 和 `maximum` 使用板端绝对计数。`delta` 为取液正向或排液负向。使用板载配置允许的原始速度和本段实际阀位。[采样规格](../spec/pump-speed-calibration.md)

```text
python firmware/tools/pump_speed_capture.py --management <管理口> --business <业务口> --serial-number <Pico序列号> --start <预期计数> --minimum <允许下界> --maximum <允许上界> --delta <有符号脉冲数> --speed <原始速度> --timeout-ms <行程期限> --valve-us <阀位> <本段.json>
python firmware/tools/pump_speed_fit.py <取液段.json> <排液段.json>
```

单程 JSON 保存带查询起止时刻的计数、停机复读和错误。主机中断时向 Pico 发送中断，以便板端尝试停机并返回已采样本。只将完整且确认停机的单程交给拟合工具。工具执行后软复位 Pico。串口经转发时，按重新枚举的端口重绑后再采下一程，恢复实验前重新交接参考。

## 四轴现场入口

[硬件配置](../../config/hardware.json)分别定义模拟与实体资源。现场配置版本 2 接通 B1 的 XYZ、B2 电机 0 和阀。B2 电机 1 为停用的蠕动泵。部署工具默认保留板载硬件配置，发布经核对的版本时以 `--replace-hardware` 安装包内配置。先核对两板接口和停机，再按[本机工作位](../../../docs/impl/field-workstation.md)复核位移与液路。AT1 位置采用相对现场参考的逻辑脉冲，手动直通后重新建立参考。

现场固件冷启动后由操作者确认针筒实际为空、机构静止、出口可接液。用维护工具和本次现场快照建立空筒参考，设置 A 位输出并撤销运动许可。本机 A 位为 1501 µs。命令输出交接声明，供现场清单的 `handover` 使用。

```powershell
python firmware/tools/sampling.py --port COM10 --snapshot <现场快照.json> --operator <操作者> --outlet 1501 --prepare-empty-syringe
```

基本准备使能 B2 注射泵、建立当前位置参考并切阀。具备 XYZ 归零能力的现场配置在交接时一并复读 XYZ。执行 `--prepare-xyz` 前，用 `--session-only` 读回配置版本、轴能力与派生搜索量，核对停靠点横移净空、各轴安全余量和按工作速度从最远端触限、释放、稳定及停靠的总耗时。现场安全余量和最坏耗时待测。维护端使用快照中的轴速度与期限，先归零 Z 并停靠，再以两个轴共同支持的速度及期限归零 XY。引用已有的 XYZ、空筒参考及出口输出时可直接生成交接声明。[归零范围](../spec/pico-firmware.md)

两板停机、泵计数、归零与阀状态均由维护工具读取。声明绑定业务口实例、快照摘要、资源版本及最后请求编号。生成后关闭维护端，直接启动共享服务接管。额外业务请求会改变编号。[现场计划交接](../../../shared-service/docs/impl/runtime-service.md#现场计划交接)

## 板端文件备份

`python firmware/tools/backup.py backup <新备份.zip> --port COM9` 保存文件和空目录。`verify <备份.zip>` 可离线复核。`restore <备份.zip> --port COM9` 在同一设备上恢复有效文件，核对文件树后复位。旧固件文件保留在归档供离线查阅。[备份与回退工具](../../tools/backup.py)
