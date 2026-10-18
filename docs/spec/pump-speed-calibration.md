# 注射泵速度参数标定

## 目标与边界

标定脚本测量电机板 2 通道 0 的脉冲速度，并拟合速度参数与脉冲/秒的关系。硬件依据见[外围硬件文档](<H:/llw_mcp-main/docs/peripheral-hardware.md>)。

脚本复用现有 `ctr.uart_2`。导入模块不初始化硬件。脚本不设置阀位、不回零、不清计数，也不修改固件内的针筒余量。标定结束后，旧控制器的余量记录不能作为实测结果。

用户提供的 POS 范围 `-200000` 至 `200000` 只作为暂定的数值保护范围。该范围不证明机械行程。调用者必须显式提供已确认的 `safe_min` 和 `safe_max`。

警告：标定会使注射器往返运动，可能吸入或排出液体。运行前必须确认阀位、液源、排液出口及机械余量。软件停止依赖控制板通信，不能提供独立急停保证。

## 文件与运行入口

- 脚本位于 `tools/pump_speed_calibration.py`。
- 主机模拟测试位于 `tests/test_pump_speed_calibration.py`。
- 运行说明与参数契约维护在本文。

```python
import pump_speed_calibration as cal

# 先填入现场确认的脉冲位置上下限。
LOW = None
HIGH = None
preview = cal.calibrate(ctr, safe_min=LOW, safe_max=HIGH)
# 核对预览后，另行调用 confirm=True 执行。
```

默认速度为 `(100, 200, 400)`，单程为 `20000` 脉冲。默认每档先向有余量的方向运动，再以同档速度回到本档起点。每次发送前重新读取位置并检查目标。任一故障后终止整个标定，不自动回程。

`confirm=False` 为默认值，只查询和打印计划。显式 `confirm=True` 才发送 RUN。预览和执行都检查板 2 全部 5 个通道空闲，以及注射泵位置稳定。板 1 需由操作人员确保空闲。

## 通信与保护

脚本只向 UART1 发送 ALLPulse、ALLRunStatus、RUN 和故障 STOP。故障 STOP 使用已知全选帧 `#STOP,1,0,11111*`，影响板 2 全部通道。

发送校验沿用字节和的低 8 位。接收器缓存分片，匹配命令名和固定字段。LF 或包含完整星号载荷后的空闲间隔作为接收边界。RUN 必须收到匹配帧的 `OK` 后缀。查询使用现有 `*载荷*` 结构。

查询应答的完整校验格式尚未确认，因此保留原始帧供核对。遇到未知格式、短帧、超长帧、拒绝或超时，脚本停止后续运动。位置要求为 5 个有限整数，状态要求为 5 个二进制字符。

默认保护参数如下：

| 参数 | 默认值或约束 |
|---|---|
| 暂定位置范围 | `-200000` 至 `200000`，可配置 |
| 现场行程范围 | `safe_min`、`safe_max` 必填，且位于暂定位置范围内 |
| 边界预留 | `5000` 脉冲，应用到现场行程上下限 |
| 单程位移 | `20000` 脉冲 |
| 查询超时 | `500 ms` |
| 单程超时 | `60 s`，不按尚未标定的比例系数计算 |
| 无进展超时 | `3 s` |
| 采样间隔 | 查询结束后等待 `50 ms`，实际时间由本地时钟记录 |
| 结束位置容差 | `20` 脉冲 |
| 最大样本数 | 每单程 `2000` 条，超出后停止 |

超时使用 `ticks_diff()` 计算，支持时钟回绕。程序异常和 Ctrl+C 均进入停止处理。已发 RUN 后，若未收到确认也尝试 STOP。停止结果单独记录；停止应答失败不能被报告为已停止。脚本被硬复位或通信硬件失效时，Python 异常处理不能保证执行。

## 时间与拟合

每次位置查询记录发送前和接收后的 `ticks_us()`。位置时间采用查询区间中点，以单程起点为相对时间基准。原始记录包含区间起止时间、位置、原始应答及是否进入拟合窗口。

采样期间不打印、不写闪存。每单程结束并确认停稳后才输出结果。返回对象保留原始样本，故障时通过 `CalibrationError.report` 保留已采集内容。

单程只使用位移进度 20% 至 80% 的样本。拟合前检查运动方向、目标范围、终点偏差和状态。位置对时间作带截距线性回归，斜率绝对值为脉冲/秒。至少需要 8 个窗口内样本及 `0.5 s` 时间跨度。

每单程输出样本数、速度、速度参数比值、R²、拟合跨度和查询最大耗时。R² 小于 `0.99` 时拒绝该次标定。时间区间只表示主机侧查询范围，控制板内部位置更新延迟仍需实测。

全部单程通过后，拟合以下 2 个模型：

```text
过原点模型：pulse_rate = k × speed
带截距模型：pulse_rate = a × speed + b
```

汇总还输出各单程相对过原点模型的最大偏差。只有一个不同速度时，带截距模型标为不可辨识。正反方向数据分别保留，不将液量换算作为此次标定结果。

## 操作命令

先将脚本上传到 Pico。以下 COM 端口需要替换为现场值：

```powershell
mpremote connect COM5 fs cp tools/pump_speed_calibration.py :pump_speed_calibration.py
mpremote connect COM5 repl
```

上传及连接可能重置 REPL 会话。按原有操作流程准备 `ctr`，并核对现场状态。随后导入模块，填写 `LOW` 和 `HIGH`，先预览再执行：

```python
preview = cal.calibrate(ctr, safe_min=LOW, safe_max=HIGH)
report = cal.calibrate(ctr, safe_min=LOW, safe_max=HIGH, confirm=True)
cal.print_report(report, raw=True)
```

已存在且需保留的 REPL 会话可使用 mpremote 的 `resume exec`，但脚本模块和 `ctr` 必须已存在：

```powershell
mpremote connect COM5 resume exec "import pump_speed_calibration as cal; preview = cal.calibrate(ctr, safe_min=LOW, safe_max=HIGH)"
```

故障时可从异常读取记录：

```python
try:
    report = cal.calibrate(ctr, safe_min=LOW, safe_max=HIGH, confirm=True)
except cal.CalibrationError as exc:
    report = exc.report
    cal.print_report(report, raw=True)
```

Ctrl+C 保留 KeyboardInterrupt，并将记录放入模块的 `last_report`。核对设备停止状态后，可调用 `cal.print_report(cal.last_report, raw=True)`。

## 验证与验收

主机运行以下命令，不连接硬件：

```powershell
python -B -m unittest discover -s tests -p test_pump_speed_calibration.py -v
```

模拟测试覆盖已知线性速度、时钟回绕、分片应答和串口延迟。故障覆盖边界拒绝、忙碌、无进展、方向错误、终点偏差、RUN 拒绝及超时、位置帧缺失与 Ctrl+C。断言预览不发 RUN，故障停止后不再回程。

实机验收需要比较正反向系数，检查原始采样与回归残差。系数仅适用于本块控制板、本通道和已测速度范围。当前尚无新脚本的实机结果。
