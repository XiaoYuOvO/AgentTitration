# 注射泵速度参数标定

## 用途与运行方式

脚本用于一次性测量注射泵的速度参数与脉冲/秒的关系。脚本复用现有 `ctr.uart_2`、`ctr.check_sum()` 和 `ctr.read_command()`。硬件依据见[外围硬件文档](<../spec/peripheral-hardware.md>)。

导入模块不操作硬件。调用 `run(ctr)` 后直接执行标定。默认速度为 `(100, 200, 400)`，每档往返一次，单程 `20000` 脉冲。脚本不切换阀位、不回零、不清计数。

警告：运行会使注射器取排液。运行前必须确认阀位、液路和剩余机械行程。故障停止帧影响电机板 2 的全部 5 个通道。测试期间不得由其他程序控制该板。

## 参数与测量方法

`run()` 参数如下：

| 参数 | 默认值 | 用途 |
|---|---|---|
| `speeds` | `(100, 200, 400)` | 本次测量的速度参数 |
| `stroke` | `20000` | 每个单程的脉冲数 |
| `lower` | `-190000` | 允许的最低脉冲位置 |
| `upper` | `190000` | 允许的最高脉冲位置 |
| `timeout_s` | `60` | 单程等待截止时间 |

用户提供的 POS 范围可能为 `-200000` 至 `200000`。默认上下限向内各留 `10000` 脉冲。该范围只用于检查数值，实际机械范围需要现场确认。可在调用中缩小上下限。

脚本优先正向运动；剩余范围不足时改为负向。每条 RUN 发送前检查当前位置和目标。脚本只查询板 2 的位置与状态，复用现有应答读取方式。遇到错误、超时或 Ctrl+C，直接尝试发送 STOP，不自动回程。

位置应答沿用现有 `*载荷*` 格式。RUN 使用实测返回的 `*OK` 作为受理确认。脚本不新增通用协议解析层。若位置或状态格式不符合预期，停止测试并保留错误文本。

每次位置查询前后记录 `ticks_us()`，采用区间中点作为样本时间。时间差通过 `ticks_diff()` 计算。运动期间不打印；单程结束后输出采样结果。实际采样间隔包含串口等待，并非固定的 sleep 时长。

拟合只采用行程 20% 至 80% 的样本。位置对时间作带截距线性回归，输出斜率、R² 和查询最大耗时。至少需要 3 个窗口内样本。R² 供人工判断，不设置自动验收门槛。

每单程输出 `k = abs(斜率) / 速度参数`。整组测试输出过原点模型 `pulse_rate = k × speed`。包含至少 2 个不同速度时，还输出带截距模型 `pulse_rate = a × speed + b`。

原始样本保留在返回结果中。最近一个单程的样本另存于模块的 `last_samples`，已完成单程保存在 `last_results`。脚本不写 Pico 文件，也不更新旧控制器的针筒余量。

## 操作命令

脚本见[标定脚本](<../../tools/pump_speed_calibration.py>)。以下命令从仓库根目录执行。先上传脚本，再按原有流程准备 `ctr`，COM 端口替换为现场值：

```powershell
mpremote connect COM5 fs cp firmware/tools/pump_speed_calibration.py :pump_speed_calibration.py
mpremote connect COM5 repl
```

上传可能重置 REPL 会话。准备好 `ctr`，并确认上下限适用于当前计数基准后执行：

```python
import pump_speed_calibration as cal
results = cal.run(ctr)
cal.print_samples(results)
```

缩小行程范围的调用示例如下。示例数值需要按现场位置修改：

```python
results = cal.run(ctr, speeds=(100, 200, 400), stroke=20000,
                  lower=-150000, upper=-50000)
```

`RESULT` 输出各单程的速度和拟合质量。`MODEL` 输出整组系数。原始采样通过 `print_samples()` 输出为 CSV。

发生故障后，核对设备状态。原始数据可通过 `cal.last_samples` 和 `cal.last_results` 读取。脚本会尝试发送停止帧，通信失效或硬复位时不能保证电机停止。

## 主机验证

从仓库根目录运行[主机测试](<../../tests/test_pump_speed_calibration.py>)，测试不连接硬件：

```powershell
python -B -m unittest discover -s firmware/tests -p test_pump_speed_calibration.py -v
```

验证覆盖已知速度系数、正反向、时钟回绕、边界检查和中断停止。实际控制板的速度系数仍由本次实机标定确定。结果只适用于该控制板、注射泵通道和已测速度范围。
