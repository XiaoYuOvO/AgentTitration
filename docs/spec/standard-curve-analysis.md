# 标准曲线分析

## 概念

| 名称 | 含义 |
|---|---|
| ROI 标定 | 九管在同一张照片中的矩形窗（像素坐标）与白参考窗，绑定相机、分辨率与相机位；由标定工具产出，带版本 |
| 标定候选 | 标定预览返回的一组管窗：由液体掩膜、列剖面与找峰分窗得到，尚未写入 |
| 标曲点 | 一个标曲管的蛋白质量（µg）与图像信号 |
| 标曲 | 信号对质量的直线拟合结果：斜率、截距、R²、反解质量 RMSE |
| 测量记录 | 一次分析的结果：所用 ROI 标定、标曲、各点残差与样品浓度 |
| 锚定 | 把像素值换算成无量纲透射率的方式，消除曝光与光源色温差异 |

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

标定阶段取一帧，按液体掩膜、列剖面与找峰分窗产生候选管窗，并把标注图一起返回供 Agent 自行核对。标定由 Agent 完成，不要求操作者参与确认。

| 参数 | 类型 | 说明 |
|---|---|---|
| `camera_id` | UUID | 必须已对 Agent 开放 |
| `expected_tubes` | 整数 | 期望管数，默认 9 |
| `detect_band` | 可选 | 找管用的行区间（图像高度分数） |
| `row_search` | 可选 | 可能出现液体的行区间 |
| `white_box` | 可选 | 白参考窗；缺省时取画面上缘固定区域 |
| `manual_rois` | 可选 | 直接给管窗，跳过自动分窗 |
| `confirm` | 布尔 | `false` 只预览；`true` 才登记标定记录。两种调用都返回标注图 |

返回：

| 字段 | 内容 |
|---|---|
| `candidate_rois[]` | `tube_id`、`x0`、`x1`、`y0`、`y1`、`mask_ratio` |
| `white_roi` | 白参考窗 |
| `annotated_image` | 标注了管窗与峰位的 JPEG，作为 MCP image 内容块返回 |
| `diagnostics` | `peak_count`、`mask_ratios`、`fallback_reason` |
| `roi_calibration_id` | 仅在 `confirm=true` 且成功登记时返回 |

峰数与 `expected_tubes` 不一致、或任一管窗的 `mask_ratio` 低于 0.2 时返回失败与标注图，不登记记录。登记成功时把标注图作为 artifact 与标定记录一起保存，供事后审计。

### MCP 工具 `analyze_standard_curve`

| 参数 | 类型 | 说明 |
|---|---|---|
| `camera_id` | UUID | 必须已对 Agent 开放 |
| `roi_calibration_id` | UUID | 固定 ROI 标定 |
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
| `measurement_id` | 已登记的测量记录 |
| `artifact` | 标注图路径（管窗、信号点、拟合线） |

### HTTP

| 路由 | 行为 |
|---|---|
| POST /v1/measurements/standard-curve/calibrations | 预览或登记 ROI 标定，写请求字段同其他写接口 |
| POST /v1/measurements/standard-curve | 分析并登记测量记录，写请求字段同其他写接口 |
| GET /v1/lab-data/roi-calibrations | 查询 ROI 标定 |
| GET /v1/lab-data/measurements | 查询测量记录，有界分页 |

## 校验与失败

| 情况 | 结果 |
|---|---|
| 相机未开放给 Agent | `FORBIDDEN`，不产生请求记录 |
| 标定不存在、相机不一致或分辨率不符 | `PRECONDITION_FAILED` |
| 标定管数少于 `standards` 项 | `INVALID_ARGUMENTS` |
| 取图失败或设备占用 | 按摄像头契约的状态返回，不登记记录 |
| 标曲点数少于 3 | `INVALID_ARGUMENTS` |
| 拟合斜率非正或 R² 低于 0.5 | 仍登记记录，返回 `quality_warning` |

## 权限

- 管理用途可读写全部标定与测量记录。
- MCP 只读已开放摄像头的标定与测量记录，可对已开放相机发起标定与分析；标定写入记录 `source` 与 `created_by`。

## 数据写回

测量记录与 ROI 标定都作为实验数据的新段，字段与并发规则见[实验数据](lab-data.md#测量记录与固定-roi-标定)。
