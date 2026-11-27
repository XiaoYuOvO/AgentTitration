# 标准曲线分析的实现

## 模块

| 位置 | 内容 |
|---|---|
| `contracts/src/standard-curve.ts` | 锚定与特征枚举、管窗、标定请求与结果、分析请求与结果 |
| `shared-service/src/infrastructure/imaging/pixels.ts` | sRGB 到线性光、掩膜、中位数取色、逐行液面检测 |
| `shared-service/src/infrastructure/imaging/features.ts` | 锚定、OD 特征 |
| `shared-service/src/infrastructure/imaging/fit.ts` | 最小二乘、R²、反解 RMSE、样品浓度 |
| `shared-service/src/infrastructure/imaging/segment.ts` | 标定用自动分窗：列剖面、平滑、平台段合并找峰、谷中点分窗 |
| `shared-service/src/application/standard-curve-analysis.ts` | 分窗提案与九管分析 |
| `shared-service/src/application/service-standard-curve.ts` | 取帧、画框标注、返回结果 |
| `shared-service/src/application/service-cameras.ts` | `rawSnapshot` 提供 BGR24，`encodeAnnotatedJpeg` 复用 ffmpeg 编码 |
| `shared-service/tests/imaging/` | 数值、分窗、服务行为测试 |

## 计算流程

1. 取一帧原始 BGR24。分析要求画面宽高与管内窗定义时一致。
2. 标定：列剖面统计掩膜像素 → 平滑 → 合并等高平台段成峰 → 峰数不符即失败 → 相邻峰之间取谷的中点分窗 → 每窗取最长液段的中间 50% 作行范围 → 在帧副本上画框 → 编码 JPEG 返回。
3. 分析：按请求给出的管窗取中位色 → 线性光 → 锚定 → OD 特征 → 质量升序取前 `fit_points` 点做最小二乘 → 样品信号代入直线 → 返回各点残差、拟合参数与样品浓度。
4. 全过程不写日志、不产生记录；服务重启不影响任何后续调用，因为管窗由调用方持有。

## 数值细节

- 质量换算：`mass_ug = volume_ul × stock_mg_ml`，不引入额外单位换算。
- 浓度：`concentration_ug_ml = ((signal − a) / b) / sample_volume_ml`，默认 `sample_volume_ml = 2.0`。
- `gain` 锚定取各通道线性光值的几何均值作参考，避免大数值溢出。
- 全部计算使用 `Float64`，中间不取整；输出信号保留 6 位小数。

## 测试

- 合成图：九管带间隙的纯色列，验证分窗数量、管窗单调、拟合斜率与样品浓度。
- 边界：管数不符、缺窗、分辨率不符、标曲点不足、斜率非正。
- 掩膜：偏暖色（未显色空白管）掩膜为空时降级为全窗中位数并标记 `mask_ratio`。
