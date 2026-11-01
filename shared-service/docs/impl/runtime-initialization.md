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

[目录装配](<../../src/infrastructure/runtime/initialize-runtime.ts>)先取得本机 NTFS 独占权，再判断目录状态。空目录或只含锁承载目录时，装配在 lease 的规范路径下创建规划子目录。journal/publications 随新目录预建，初始为空。真实追加 Worker 启动后，文件逐个独占创建、同步、关闭和重读。全部文件成功后，装配调用[首次日志初始化](<initial-publication.md>)。

已有数据时，装配启动只读 Worker。[已有目录检查](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)验证配置、引用文件、凭据与权威日志。[引用校验](<../../src/domain/runtime-data-references.ts>)检查身份唯一性、清洗废液位、目标相机位及来源关系。已初始化的模拟设备和全部模拟来源也必须能从日志重建。旧初始代次缺少 journal/publications 时，校验仍可成功。init 保持该目录缺失，后续创建由恢复装配控制。

| 目录状态 | 输出状态 | 退出码 |
|---|---|---:|
| 新目录初始化成功 | initialized | 0 |
| 已有文件全部验证通过 | already_initialized | 0 |
| 数据缺失、损坏或引用失效 | recovery_required | 1 |
| 目录独占权已被持有 | occupied | 1 |
| 初始化或资源关闭失败 | failed | 1 |

文件会话正常关闭后，装配才释放目录独占权。会话失效时保留登记。初始化失败保留全部文件，后续调用进入恢复判断。

## 验证入口

[真实 CLI 验证](<../../tests/service/runtime-init.windows.test.ts>)的 4 项测试通过。首次初始化验证严格文件模型和权威实体重建。发布目录初始为空，绑定同一 lease 的真实 Worker 可准备随机候选。重复调用比较原文件字节，并检查原令牌保持原值。

旧目录用例只移除新建临时目录中的空 publications，再执行 init。结果为 already_initialized，目录仍然缺失。配置、凭据及权威日志的 6 份文件字节保持原值。坏废液位、坏相机位和缺失凭据均返回恢复要求。已有用户文件、目录占用和不支持模式另有主路径验证。

发布目录的首轮关键验证共 3 个文件、15 项测试通过，包含[只读独立启动](<../../tests/service/service-run.windows.test.ts>)和[首次日志发布](<../../tests/persistence/initial-publication.windows.test.ts>)。类型检查和构建通过。lint 为 0 条错误、48 条既有警告。生产变更只增加 1 个目录项。
