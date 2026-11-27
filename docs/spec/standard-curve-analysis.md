# 标准曲线分析

## 概念

| 名称 | 含义 |
|---|---|
| 管窗 | 一支管在画面中的矩形（像素坐标）与白参考窗 |
| 标定候选 | 由液体掩膜、列剖面与找峰分窗得到的一组管窗，尚未被任何记录持有 |
| 标曲点 | 一支标曲管的蛋白质量（µg）与图像信号 |
| 标曲 | 信号对质量的直线拟合结果：斜率、截距、R²、反解质量 RMSE |
| 锚定 | 把像素值换算成无量纲透射率的方式，消除曝光与光源色温差异 |

管窗由调用方在两次调用之间自己保存：标定工具返回候选管窗，计算工具接收同一组管窗。服务不保存标定与结果。

## 算法

### 1. 取色

对每个管窗裁剪后按行扫描液体区，取掩膜像素的中位数作为该管的 sRGB 值。掩膜条件：`0.5·(G+B) − R > 20` 且 `max(R,G,B) > 35`。掩膜不足时退化为窗口内全部像素的中位数，并在结果里标记。

### 2. 线性光与锚定

`sRGB → 线性光` 按 IEC 61966-2-1。锚定取下列之一，默认 `gain`：

| 锚定 | 透射率 |
|---|---|
| `white` | `lin(I) / lin(I_白参考)` |
| `blank` | `lin(I) / lin(I_第1管)` |
| `gain` | `lin(I) / geomean_k lin(I_k)`，k 为全部标曲管 |

### 3. 特征

光密度 `OD_c = −log10(T_c)`，c ∈ {R,G,B}。可用特征：`od_r`、`od_g`、`od_b`、`od_rb`、`od_gb`、`blue`、`lum`。默认 `od_b`。

### 4. 拟合

`signal = a + b · mass`，最小二乘。输出 R²、反解质量误差 `RMSE = rms((signal − a)/b − mass)`。默认使用全部 8 点。少于 3 点时拒绝分析。

样品浓度：`concentration_ug_ml = ((signal_sample − a) / b) / V_ml`，`V_ml` 为样品在终体积中的取样体积（默认 2.0 mL）。

### 5. 质量

标曲点质量 `mass_ug = volume_ul × stock_mg_ml`（mg/mL 与 µg/µL 数值相同）。质量由调用方按实验方案给出，服务不复核体积。

## 接口

### MCP 工具 `calibrate_standard_curve`

取一帧，按液体掩膜、列剖面与找峰分窗产生候选管窗，并把标注图一起返回。工具只做识别，不保存任何东西：Agent 看标注图核对后，把返回的管窗原样传给计算工具。

| 参数 | 类型 | 说明 |
|---|---|---|
| `camera_id` | UUID | 必须已对 Agent 开放 |
| `expected_tubes` | 整数 | 期望管数，默认 9 |
| `detect_band` | 可选 | 找管用的行区间（图像高度分数） |
| `row_search` | 可选 | 可能出现液体的行区间 |
| `manual_rois` | 可选 | 直接给管窗，跳过自动分窗 |

返回：

| 字段 | 内容 |
|---|---|
| `candidate_rois[]` | `tube_id`、`x0`、`x1`、`y0`、`y1` |
| `white_roi` | 白参考窗 |
| `annotated_image` | 标注了管窗的 JPEG，作为 MCP image 内容块返回 |
| `diagnostics` | `peak_count`、`mask_ratios`、`fallback_reason` |

峰数与 `expected_tubes` 不一致、或任一管窗的 `mask_ratio` 低于 0.2 时返回失败与标注图。

### MCP 工具 `analyze_standard_curve`

| 参数 | 类型 | 说明 |
|---|---|---|
| `camera_id` | UUID | 必须已对 Agent 开放 |
| `rois` | 数组 | 管窗集合，来自标定工具，需覆盖全部标曲管与样品管 |
| `white_roi` | 对象 | 白参考窗；`white` 锚定时使用 |
| `standards` | 数组 | `{ tube_id, mass_ug }`，默认 8 项 |
| `sample` | 对象 | `{ tube_id, sample_volume_ml }` |
| `anchor` | 枚举 | `white`、`blank`、`gain`，默认 `gain` |
| `feature` | 枚举 | 默认 `od_b` |
| `fit_points` | 整数 | 参与拟合的标曲点数，默认 8，按质量升序截取 |

返回：

| 字段 | 内容 |
|---|---|
| `points[]` | `tube_id`、`mass_ug`、`signal`、`residual_ug`、`mask_ratio` |
| `curve` | `slope`、`intercept`、`r2`、`rmse_ug`、`points_used` |
| `sample` | `tube_id`、`signal`、`concentration_ug_ml` |
| `image` | 本次分析的 JPEG，作为 MCP image 内容块返回 |

### HTTP

| 路由 | 行为 |
|---|---|
| POST /v1/measurements/standard-curve/calibrations | 只读识别：返回候选管窗与标注图 |
| POST /v1/measurements/standard-curve | 按请求中的管窗计算标曲与样品浓度 |

## 校验与失败

| 情况 | 结果 |
|---|---|
| 相机未开放给 Agent | `FORBIDDEN` |
| 取图失败或设备占用 | 按摄像头契约的状态返回 |
| 管窗缺少标曲管或样品管 | `INVALID_ARGUMENTS` |
| 标曲点数少于 3 | `INVALID_ARGUMENTS` |
| 拟合斜率非正或 R² 低于 0.5 | 仍返回结果，附 `quality_warning` |

## 结果去向

当前版本只把结果返回给调用方，不写入实验数据、不落权威日志、不生成持久记录。标定与测量的保存方式待定，见[实验目标](../intent/bradford-standard-curve.md#待定)。
