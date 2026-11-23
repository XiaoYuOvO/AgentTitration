# PicoPython 固件实现状态

板端[增量解码器](../../protocol/framing.py)和[通信会话](../../app/session.py)已在 RP2040 Pico、MicroPython 1.24.1 上从 RAM 运行。会话实现 SYNC、PING、CAPS 和 STATE，保持 UNARMED。控制板应答、停止、执行量、固件部署与回退仍待实测。

## 裸板维护

Windows 维护工具使用 Python 3.10 及以上版本。安装[固定版本依赖](../../tools/requirements.txt)后，在仓库根目录运行 `python firmware/tools/pico.py list`。对所选板执行 `inspect --port COM9 --instance-id '<枚举所得实例 ID>'` 或 `ram-test`，两者均使用同一[工具入口](../../tools/pico.py)和设备参数。进入 raw REPL 会中断当前程序，检查结束后返回交互提示符。主机回归命令为 `python -B -m unittest discover -s firmware/tests -v`。

目标裸板通过 USB CDC 接收 14 帧，发出 21 帧，包括三次带独立校验值的 SYNC 回复、重复 PING 的登记确认和结果、CRC 错误及跳号后的恢复，以及能力页、平台和阀状态查询。共享服务读取了全部回复，通过原请求解码 10 个 R 帧。发送端使用二进制标准输出保留 LF。测试前后板上 8 个文件的 SHA-256 一致。此项验证使用维护模式的 RAM 入口；上电启动、拔线重连与复位隔离另行验收。

## 无运动诊断包

[构建工具](../../tools/package_firmware.py)的 `build-package --revision HEAD --destination artifacts/m3-firmware` 从已提交源码构建 at-diag.1，`verify-package <ZIP>` 校验源码、配置与清单。[启动入口](../../main.py)加载诊断配置，使用与 RAM 测试相同的 [USB 收发模块](../../drivers/host_transport.py)。12 个 CAPS 页均报告未验证；位置和控制板计数报告未知。正常启动和部署回退的实测结果单独记录。

## 板端文件备份

维护工具的 `backup --port COM9 --instance-id '<枚举所得实例 ID>' --destination <维护目录>` 在主机原子发布 ZIP。`verify-backup <ZIP>` 可在断开 Pico 后复核文件树、长度与 SHA-256。实测的 RP2040 裸板共备份 8 个文件，其中 main.py 的 SHA-256 为 `fa32bee8236a5f9630c04267eb7e726817aca5ef83db777f995f9718637bb701`，与研究样本不同。维护时使用对应实板的备份。板端回写与复位启动需要单独验收。

- [固件架构与板端职责](../spec/pico-firmware.md)
- [外围硬件与控制板接口](../spec/peripheral-hardware.md)
- [注射泵速度参数标定方案](../spec/pump-speed-calibration.md)
- [部署与实机验收](../spec/build-deployment.md)
- [模拟 AT1 实现](../../../shared-service/docs/impl/simulated-at1.md)
