# PicoPython 固件实现状态

板端[增量解码器](../../protocol/framing.py)和[通信会话](../../app/session.py)已在 RP2040 Pico、MicroPython 1.24.1 上从 RAM 运行。会话实现 SYNC、PING、CAPS 和 STATE，保持 UNARMED。诊断包已在同一裸板部署并通过复位启动验证。控制板应答、停止反馈、执行量和实板回退仍待验收。

## 裸板维护

Windows 维护工具使用 Python 3.10 及以上版本。安装[固定版本依赖](../../tools/requirements.txt)后，在仓库根目录运行 `python firmware/tools/pico.py list`。对所选板执行 `inspect --port COM9 --instance-id '<枚举所得实例 ID>'` 或 `ram-test`，两者均使用同一[工具入口](../../tools/pico.py)和设备参数。进入 raw REPL 会中断当前程序，检查结束后返回交互提示符。主机回归命令为 `python -B -m unittest discover -s firmware/tests -v`。

目标裸板通过 USB CDC 接收 14 帧，发出 21 帧，包括三次带独立校验值的 SYNC 回复、重复 PING 的登记确认和结果、CRC 错误及跳号后的恢复，以及能力页、平台和阀状态查询。共享服务读取了全部回复，通过原请求解码 10 个 R 帧。发送端使用二进制标准输出保留 LF。测试前后板上 8 个文件的 SHA-256 一致。此项验证使用维护模式的 RAM 入口。正常启动与同次运行的串口重开见下文。

## 无运动诊断包

[构建工具](../../tools/package_firmware.py)的 `build-package --revision HEAD --destination artifacts/m3-firmware` 从已提交源码构建 at-diag.1，`verify-package <ZIP>` 校验源码、配置与清单。[启动入口](../../main.py)加载诊断配置，使用与 RAM 测试相同的 [USB 收发模块](../../drivers/host_transport.py)。12 个 CAPS 页均报告未验证；位置和控制板计数报告未知。诊断包不初始化控制板 UART 和阀 PWM。

## 板端文件备份

维护工具的 `backup --port COM9 --instance-id '<枚举所得实例 ID>' --destination <维护目录>` 在主机原子发布 ZIP。`verify-backup <ZIP>` 可在断开 Pico 后复核文件树、长度与 SHA-256。实测的 RP2040 裸板共备份 8 个文件，其中 main.py 的 SHA-256 为 `fa32bee8236a5f9630c04267eb7e726817aca5ef83db777f995f9718637bb701`，与研究样本不同。维护时使用对应实板的备份。备份保存在操作者指定的维护目录。

## 部署与正常启动

使用同一工具入口，`deploy --package <ZIP> --backup <备份 ZIP>` 持有设备互斥对象，先核对当前文件树，再暂存原启动入口，回读核对各成员，最后发布 main.py。指定 `--reset` 后，工具复位并按原设备实例重新查找端口，核对首次 SYNC、PING、STATE SYSTEM 和全部 CAPS 页。上述操作均需指定端口和实例 ID。`status` 直接在运行中的诊断固件上查询。`verify-device --package <ZIP> --reset` 在停机维护中校验包成员，再复位验证启动。`rollback --package <ZIP> --backup <备份 ZIP>` 按现场备份恢复原文件树，恢复后的启动由操作者另行确认。主机测试覆盖部署和回退期间各文件变更点中断后继续执行。

COM9 上的 RP2040 Pico 已部署源码提交 `be5a0c2da73d` 构建的 at-diag.1。板端文件树回读一致，复位一次后由 main.py 启动。首次 SYNC 报告上一请求编号 0、模式 UNARMED。12 个能力页全部报告未验证。关闭并重新打开主机串口后，SYNC 报告上一请求编号 14，后续查询编号延续至 28。共享服务的 AT1 解码器离线复核了两次查询中的 58 个回复帧。原始报文保存在本机 `artifacts/m3-pico-startup.json` 和 `artifacts/m3-pico-reconnect.json`。

本次实测在复位启动后保留诊断固件。物理拔插和断电恢复、共享服务直接占用真实串口、实板回退及控制板反馈仍待验收。

- [固件架构与板端职责](../spec/pico-firmware.md)
- [外围硬件与控制板接口](../spec/peripheral-hardware.md)
- [注射泵速度参数标定方案](../spec/pump-speed-calibration.md)
- [部署与实机验收](../spec/build-deployment.md)
- [模拟 AT1 实现](../../../shared-service/docs/impl/simulated-at1.md)
