# CLI 运行目录初始化

[CLI](<../../src/cli.ts>)的 init 生成真实候选配置、独立模拟快照和用途凭据，再发布首次权威日志。入口遵守[初始化规格](<../spec/configuration.md#m1-初始化文件>)。

```powershell
node dist/shared-service/src/cli.js init --runtime "<运行目录>"
```

M1 默认使用模拟模式。显式传入 --mock=false 时，CLI 在访问目录前返回 UNSUPPORTED_MODE。初始化装配只在 init 处理器内加载。服务查询和任务命令连接已有服务。[只读 service run](<read-only-service-run.md>)负责独立启动与退出。

## 候选配置与模拟状态

[配置模型](<../../../contracts/src/service-config.ts>)定义 12 个配置分组。[候选构造](<../../src/infrastructure/runtime/initial-runtime-bundle.ts>)生成 15 根目标管、1 个相机位和 15 个废液位。真实来源为共用水源和 UV 源，初始库存均为 unknown。真实行程和操作期限为 null，运动能力关闭。旧阀参数保留 duty_u16 与周期。

模拟快照使用现有固定夹具。[初始设备构造](<../../src/infrastructure/simulation/initial-device.ts>)只建立 UNSYNCED 和未知物理状态。模拟库存引用独立初始化声明，与真实来源 ID 分开。配置中的 simulation_device_id 关联日志设备实体。

[凭据适配](<../../src/infrastructure/runtime/initial-credentials.ts>)为 vision、mcp 和 management 各生成 32 字节随机量。凭据字节保存在准备闭包中。公开结果只包含用途和文件位置。

## 持锁初始化与已有目录

[目录装配](<../../src/infrastructure/runtime/initialize-runtime.ts>)先取得本机 NTFS 独占权，再判断目录状态。空目录或只含锁承载目录时，装配创建规划子目录并启动真实追加 Worker。文件逐个独占创建、同步、关闭和重读。全部文件成功后，装配调用[首次日志初始化](<initial-publication.md>)。

已有数据时，装配启动只读 Worker。[已有目录检查](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)验证配置、引用文件、凭据与权威日志。[引用校验](<../../src/domain/runtime-data-references.ts>)检查身份唯一性、清洗废液位、目标相机位及来源关系。已初始化的模拟设备和全部模拟来源也必须能从日志重建。

| 目录状态 | 输出状态 | 退出码 |
|---|---|---:|
| 新目录初始化成功 | initialized | 0 |
| 已有文件全部验证通过 | already_initialized | 0 |
| 数据缺失、损坏或引用失效 | recovery_required | 1 |
| 目录独占权已被持有 | occupied | 1 |
| 初始化或资源关闭失败 | failed | 1 |

文件会话正常关闭后，装配才释放目录独占权。会话失效时保留登记。初始化失败保留全部文件，后续调用进入恢复判断。

## 验证入口

[真实 CLI 验证](<../../tests/service/runtime-init.windows.test.ts>)覆盖首次初始化、严格文件模型和权威实体重建。重复调用比较原文件全部字节，并检查原令牌保持原值。坏废液位、坏相机位和缺失凭据均返回恢复要求。已有用户文件、目录占用和不支持模式另有主路径验证。

第 2 轮关键验证共 2 个文件、5 项测试通过，包含初始化和既有 HTTP/CLI 调用。首次日志初始化的 6 项测试在首轮通过。既有 CLI 主流程沿用 30000 ms 测试期限。

类型检查、构建和 80 份公共 Schema 生成通过。lint 为 0 条错误、40 条警告。新增警告为已有目录检查函数的复杂度 14，低于硬上限 20。独立审查发现的引用完整性问题已修复，复核未发现必改项。
