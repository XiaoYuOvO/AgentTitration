# 模拟日志恢复装配

[恢复入口](<../../src/infrastructure/runtime/recover-runtime-journal.ts>)在原文件会话上准备新代次和恢复写入器。调用遵守[恢复装配规格](<../spec/runtime-and-discovery.md>)。[独立等待服务](<wait-service-run.md>)已使用恢复后的写入器，设备状态更新仍待装配。

## 验证与来源

入口先读取凭据，再调用[配置装载器](<../../src/infrastructure/runtime/runtime-configuration.ts>)。装载器复用原目录检查的格式、引用与超时规则，返回配置和固定模拟快照。[目录检查](<../../src/infrastructure/runtime/inspect-initialized-runtime.ts>)继续使用同一规则。

原日志读取完成后，入口核对设备与来源批次。入口随后通过原追加会话准备父目录。[来源处理器](<../../src/infrastructure/runtime/runtime-recovery-source.ts>)按完整前缀和尾片段使用静态分派。

输出路径使用随机 UUID。完整前缀交给[正常换代](<complete-publication.md>)。尾片段先保存证据及有效前缀，再交给统一发布协调器。只有协调器确认发布并交接真实 Reader 后，入口才打开新活动段。

## 完整状态提交

[写入器](<../../src/infrastructure/persistence/journal-writer.ts>)先接管真实恢复源。入口依次保存代次中的全部隔离证据。旧证据使用原幂等回执。

commitRecovery 从[业务状态](<../../src/infrastructure/persistence/business-commit-state.ts>)的私存实体集合生成声明。[恢复构造与匹配](<../../src/infrastructure/persistence/business-recovery-matching.ts>)共用候选构造规则。全部任务和库存进入同一次恢复判定，调用方只提供身份与时刻。

恢复提交复用原队列、前驱检查和刷盘门禁。提交确认后，入口再次读取整条链。代次与恢复回执边界均一致时，入口才返回写入器和新段句柄。

## 失败与资源

[结果模型](<../../src/infrastructure/runtime/runtime-recovery-types.ts>)保存失败阶段与原始诊断。失败时，入口尝试关闭已取得的新段句柄。关闭故障独立保留。调用方仍负责排空会话和释放目录。

入口只交接日志状态。HTTP、任务驱动和模拟设备由后续服务装配启动。恢复后的物理状态继续需要新鲜证据与独立许可。

## 验证入口

[真实目录验证](<../../tests/service/runtime-recovery.windows.test.ts>)覆盖完整恢复、旧目录补建、尾隔离和再次恢复。验证另注入配置或日志拒绝、发布不确定、维护或恢复同步失败，以及最终读取和独立关闭故障。

[完整状态验证](<../../tests/persistence/simulation-business-commit.test.ts>)通过 commitRecovery 保存在途任务中断。500 步预算与 8750 nl 来源预留保持原值。同步完成前，原实体与恢复门禁保持原值。

第二轮关键验证共 4 个文件、33 项测试通过。验证包含初始化和只读独立启动回归。类型检查、构建和 lint 通过，独立静态审查未发现必改项。
