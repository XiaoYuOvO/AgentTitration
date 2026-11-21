# 模拟 Z 有限运动与原始事实

[模拟 Pico](<../../src/infrastructure/simulation/simulated-pico.ts>)通过 MoveZHandler 接入 MZ，遵守[Z 运动规格](<../spec/simulated-device.md>)。ZStateHandler 负责资源查询，参考处理器从固定位置表取得 Z 状态。三泵仍引用原状态对象，资源查询沿用同一字段编码。

[能力定义](<../../src/infrastructure/simulation/simulated-capabilities.ts>)为 Z 提供独立行程。CAPS、REF 和 MZ 共用数值边界。第 3 页报告已验证的软件运动，停止与回零能力保持原值。

[SimulatedZUnit](<../../src/infrastructure/simulation/simulated-pico-unit.ts>)沿用普通槽与绝对期限。完整结果累计软件位置与计数，UNKNOWN 使 Z 参考和位置失效，并关闭运动许可。SYNC 后，原运动继续推进到原定终点或期限。Z 的参考及运动起止同时推进[平台版本](<simulated-xy.md>)，供 XY 定位复核。

[M1 观测](<../../../contracts/src/device-observation.ts>)接收 MZ 终态。正式解析器复用已有单轴结果规则。[运行命令](<../../src/infrastructure/runtime/runtime-device-commands.ts>)保存发送意图、登记、终态和资源查询，[管理运动投影](<platform-motion-commit.md>)在事实刷盘后显式提交设备替换。

[字节测试](<../../tests/simulation/simulated-z.test.ts>)覆盖下针、抬针、零步和重复请求。测试同时核对忙状态、软件计数、拒绝保持及 UNKNOWN 失效。SYNC 测试分别核对成功原期限和 UNKNOWN 原截止点。保活失效测试核对原单元完成后的位置、计数及 HOLD。

[真实文件验证](<../../tests/device/device-state-recovery.windows.test.ts>)使用文件 Worker 和独立模拟 Pico 保存 MZ 成功与 UNKNOWN。日志按实例、代次、操作和编号关联，再核对登记与终态顺序。完整发布链重读后，业务设备和库存保持原值，初始化日志保持原字节。

第 1 轮 6 个文件、55 项关键测试通过。第 2 轮新增的 2 项原期限回归通过。类型检查、构建及 83 份公共 Schema 生成通过。lint 为 0 条错误、54 条复杂度警告。
