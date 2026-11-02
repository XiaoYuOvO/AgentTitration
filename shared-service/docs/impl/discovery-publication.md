# 发现文件发布与原实例撤销

[DiscoveryPublication](<../../src/infrastructure/runtime/discovery-publication.ts>)保存单次服务实例的发现入口，并在正常退出时撤销原实例入口。行为遵守[发现文件生命周期](<../spec/runtime-directory.md#发现信息发布>)。调用方负责目录独占权与实际端口监听。

## 源内容与句柄

[CreateOnlyPublicationPort](<../../src/ports/platform.ts>)接受可选 expected_source，保存字节长度与 SHA-256。长度最多为 1048576 字节。[路径组合](<../../src/infrastructure/platform/create-only-publication.ts>)在客户端入队前验证并复制期望。Worker 协议保留该字段。

[文件后端](<../../src/infrastructure/platform/read-session-backend.ts>)以 publication_file 打开源，拒绝 WRITE 与 DELETE 共享。[源内容核对](<../../src/infrastructure/platform/publication-source-verification.ts>)通过该句柄分块读取，每次最多 65536 字节。长度、EOF 和哈希全部一致后，后端才检查目标并改名。源句柄和父链持续保留。

内容不符时返回 SOURCE_CONTENT_MISMATCH，关闭本次句柄并保留文件。已知读取故障返回未开始结果。异常读取结果冻结会话，保留现场。原不覆盖改名的目标保护和关闭规则继续生效。

## 发布与撤销

构造器复制并校验发现信息，再私存规范字节。discovery 属性返回独立副本。公开副本和原输入的修改不会改变后续核对依据。

publish 准备同目录候选，携带私存字节的长度与哈希首次发布固定入口。发布后逐字节重读一致，状态才变为 published。已有入口保持原值。

retire 以固定入口为源，携带相同内容依据，改名到本实例的退役文件。平台通过原源句柄核对当前内容。其他实例或内容变化时，操作拒绝移动入口。退役文件重读通过后，状态变为 retired。重复撤销返回已确认成功。

结果不明或发布后重读失败时，状态变为 uncertain。该对象后续发布和撤销均被拒绝。明确未开始的失败停止该对象，文件保持原样。

## 验证与启动依赖

第 2 轮关键验证共 5 个文件、23 项测试通过：

- [发现生命周期](<../../tests/service/discovery-publication.windows.test.ts>)覆盖发布、撤销、私存副本、重复调用、旧入口保护、内容变化及发布后读失败。
- [真实 Worker](<../../tests/platform/runtime-create-publication.windows.test.ts>)覆盖源长度、哈希拒绝及期望副本，并保留初始化重建回归。
- [原生文件竞争](<../../tests/platform/create-only-backend.windows.test.ts>)验证分块读取与改名共用源句柄，核对期间拒绝外部写入。
- [消息状态机](<../../tests/platform/read-session-message.test.ts>)验证排队期望副本、失败映射和截止时间。
- [读取故障分类](<../../tests/platform/publication-source-fault.test.ts>)验证 ReadFileCount 保留句柄。已知 ReadFile 调用失败仍可关闭和排空。

类型检查与构建通过。lint 为 0 条错误、40 条存量警告。

[独立等待服务](<wait-service-run.md>)与[显式只读 API](<read-only-service-run.md>)共用发现发布和正常撤销。异常退出遗留的合法入口先由[旧发现退役](<stale-discovery-retirement.md>)保留原字节，再发布新实例。[恢复写入器](<recovery-handoff.md#写入门禁>)要求新的空活动段。后续代次按[连续发布链](<publication-chain.md>)推进。[记录候选](<tail-isolation.md#新代次与发布候选>)和[发布协调器](<tail-isolation.md#发布与重读交接>)已通过真实 Worker 验证。等待服务只在恢复提交和发现发布确认后开放新提交。
