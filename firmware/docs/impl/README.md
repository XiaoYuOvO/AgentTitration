# PicoPython 固件实现状态

重写后的 MicroPython 固件尚未编写或部署。[固件架构](<../spec/pico-firmware.md>)中的模块和调度属于待实现规格，硬件分析与独立标定工具分别记录。

当前辅助工具为[注射泵速度参数标定](<pump-speed-calibration.md>)。对应代码为[标定脚本](<../../tools/pump_speed_calibration.py>)与[主机测试](<../../tests/test_pump_speed_calibration.py>)。该工具复用原控制器接口，重写固件仍需独立实现和验收。

后续固件代码结构、部署、回退和目标运行时验证结果写入本层。跨组件联调见[集成状态](<../../../docs/impl/README.md>)。
