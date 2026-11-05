# 模拟能力查询与持久化

[能力表](<../../src/infrastructure/simulation/simulated-capabilities.ts>)提供固定 12 页。页面顺序遵守[能力查询规格](<../spec/simulated-capabilities.md>)。每次读取返回独立对象，固定定义保持冻结。

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)使用具体 CAPS 处理器读取能力页。SYRINGE、WATER、UV 声明当前模拟泵运动支持。[针筒运动](<simulated-syringe.md>)按独立范围检查阀版本，[阀控制](<simulated-valve.md>)声明 US 输出支持。[同板双泵](<simulated-pump-parallel.md>)提供已验证的组合描述。[Z 有限运动](<simulated-z.md>)报告 STEP 和独立行程。[XY 与平台](<simulated-xy.md>)报告对应定位范围。其余资源保持未验证。CAPS 只登记并返回查询结果，原运动与许可保持原值。

[观测契约](<../../../contracts/src/device-observation.ts>)接收完整 CAPS 终态。结果头的 reason 沿用 AT1 扩展标识。[开放边界清单](<../../../scripts/open-error-boundaries.mjs>)记录该外部来源，模拟 Pico 的内部结果原因仍使用原枚举。

[设备状态构造](<../../src/application/device/prepare-device-state.ts>)使用[三泵能力投影](<pump-state-commit.md>)核对命令页、同步连接与数值边界。verified=true 保存 can_move，verified=false 保留旧能力候选。只有本次泵能力与主机设备版本变化。

[事实匹配](<../../src/infrastructure/persistence/business-device-state-matching.ts>)复用私存刷盘索引，并调用具体投影类匹配 STATE 资源或 CAPS 页。状态发布与重放沿用[设备状态提交](<device-state-commit.md>)。

[字节验证](<../../tests/simulation/simulated-pico.test.ts>)覆盖 12 页、页结束、无效页和运动期间查询。[持久化验证](<../../tests/persistence/device-state-commit.test.ts>)覆盖能力成立、未验证失效、页不匹配及重放。[真实恢复验证](<../../tests/device/device-state-recovery.windows.test.ts>)使用文件 Worker 与模拟 Pico 保存恢复后的三泵能力。

能力查询及状态提交已与[无活动停止](<idle-halt.md>)共同验证。[独立模拟 UV 服务](<runtime-uv-service.md>)使用能力与停止依据准备本次连接，恢复阻塞时保留[等待分支](<wait-service-run.md>)。
