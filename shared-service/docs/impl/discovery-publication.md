# 发现文件发布与原实例撤销

[DiscoveryPublication](<../../src/infrastructure/runtime/discovery-publication.ts>)保存单次服务实例的发现入口，并在正常退出时撤销原实例入口。行为遵守[发现文件生命周期](<../spec/runtime-directory.md#发现信息发布>)。调用方负责目录独占权与实际端口监听。

## 源内容与文件状态

[CreateOnlyPublicationPort](<../../src/ports/platform.ts>)接受待发布文件的字节长度与 SHA-256。客户端入队时复制期望，Worker 接收边界校验字段。源内容、对象身份和残留源的处理见[文件首次发布](<first-publication.md>)。
## 发布与撤销

构造器复制并校验发现信息，再私存规范字节。discovery 属性返回独立副本。公开副本和原输入的修改不会改变后续核对依据。

publish 准备同目录候选，携带私存字节的长度与哈希首次发布固定入口。发布后逐字节重读一致，状态才变为 published。已有入口保持原值。

retire 以固定入口为源，携带相同内容依据，发布为本实例的归档文件并清除原入口。平台通过原源句柄核对当前内容。其他实例或内容变化时，操作拒绝移动入口。退役文件重读通过后，状态变为 retired。重复撤销返回已确认成功。

结果不明或发布后重读失败时，状态变为 uncertain。该对象后续发布和撤销均被拒绝。明确未开始的失败停止该对象，文件保持原样。

## 验证与启动依赖

- [发现生命周期](<../../tests/service/discovery-publication.windows.test.ts>)覆盖发布、撤销、私存副本、重复调用、旧入口保护、内容变化及发布后读失败。
- [真实 Worker](<../../tests/platform/runtime-create-publication.windows.test.ts>)覆盖源长度、哈希拒绝及期望副本，并保留初始化重建回归。
- [发布故障测试](<../../tests/platform/create-only-backend.windows.test.ts>)覆盖目标冲突与源清理故障。
- [消息状态机](<../../tests/platform/file-session-message.test.ts>)验证排队期望副本、失败映射和截止时间。

类型检查与构建通过。lint 为 0 条错误、40 条存量警告。

[独立等待服务](<wait-service-run.md>)与[显式只读 API](<read-only-service-run.md>)共用发现发布和正常撤销。异常退出遗留的合法入口先由[旧发现退役](<stale-discovery-retirement.md>)保留原字节，再发布新实例。[恢复写入器](<recovery-handoff.md#写入门禁>)要求新的空活动段。后续代次按[连续发布链](<publication-chain.md>)推进。[记录候选](<tail-isolation.md#新代次与发布候选>)和[发布协调器](<tail-isolation.md#发布与重读交接>)已通过真实 Worker 验证。等待服务只在恢复提交和发现发布确认后开放新提交。
