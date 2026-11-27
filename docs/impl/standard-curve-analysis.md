# 标准曲线分析的实现

## 模块

| 位置 | 内容 |
|---|---|
| `contracts/src/standard-curve.ts` | 输入输出类型、锚定与特征枚举、ROI 标定与测量记录模型 |
| `shared-service/src/infrastructure/imaging/srgb.ts` | sRGB 到线性光、掩膜、中位数取色 |
| `shared-service/src/infrastructure/imaging/features.ts` | 锚定、OD 特征 |
| `shared-service/src/infrastructure/imaging/fit.ts` | 最小二乘、R²、反解 RMSE、样品浓度 |
| `shared-service/src/application/service-standard-curve.ts` | 取帧、按标定裁剪、计算、登记测量记录 |
| `shared-service/src/infrastructure/persistence/lab-measurement-ledger.ts` | 测量记录与 ROI 标定的检查点读写 |
| `dsh/src/mcp/tools/analyze-standard-curve.ts` | MCP 工具装配与结果整形 |
| `shared-service/tests/imaging/`、`tests/contracts/standard-curve.test.ts` | 数值与契约测试 |

## 计算流程

1. 读 ROI 标定，核对 `camera_id`、分辨率与相机位；不一致直接失败。
2. 通过摄像头服务取一帧 JPEG（`camera-capture` 的 snapshot 路径），解码为 RGB。
3. 按每个管窗裁剪，做液体掩膜与逐行扫描，取掩膜像素中位数；掩膜比例低于 0.2 时记录 `mask_ratio` 并在结果里标记退化。
4. 白参考窗按同样方式取色。
5. 线性光化 → 锚定 → OD 特征 → 得到每管信号。
6. 按质量升序取前 `fit_points` 点做最小二乘，算 R² 与 RMSE。
7. 样品信号代入直线，按 `sample_volume_ml` 换算浓度。
8. 生成标注图（管窗、点、拟合线）写入 `artifacts/`，登记测量记录并返回。

## 持久化

- ROI 标定与测量记录都写入权威日志的检查点，与药品目录同一套基线哈希与版本规则。
- 文件基线分别是 `data/roi-calibrations.json` 与 `data/measurements.json`，`config reload` 不重读；运行中修改走写入接口。
- 测量记录一经登记不修改，重新分析产生新记录并引用原 ROI 标定版本。

## 数值细节

- 质量换算：`mass_ug = volume_ul × stock_mg_ml`，不引入额外单位换算。
- 浓度：`concentration_ug_ml = ((signal − a) / b) / sample_volume_ml`，默认 `sample_volume_ml = 2.0`。
- `geomean` 锚定使用自然对数均值后取指数，避免大数值溢出。
- 全部计算使用 `Float64`，中间不取整；输出信号保留 6 位小数。

## 测试

- 合成图：已知 RGB 与质量，验证锚定后 OD 单调、拟合斜率与理论一致。
- 边界：掩膜全空、标定管数不足、分辨率不符、斜率非正。
- 契约：MCP 输入输出与 HTTP 结果一致；测量记录写回后可查询、可导出。
