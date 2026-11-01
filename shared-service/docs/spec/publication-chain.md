# 连续不可变发布记录

## 权威选择

权威发布采用不可变连续记录。journal/manifest.json 保持现有 PublicationManifest 字段，只作为固定初始入口，首次发布后不替换。后续代次通过 journal/publications 内确定序号的文件发布。新文件使用已验证的 create_only；目标已存在时拒绝，不覆盖或跳号。

本方案满足[恢复与原始依据保护目标](<../intent/001-shared-device-service.md#配置与运行数据>)。发现信息继续遵守独立的[发现生命周期](<runtime-directory.md#发现信息发布>)，普通缓存替换不属于权威发布路径。

## 格式与哈希

发布记录采用 schema_version=1，严格字段如下：

- publication_seq：从 1 连续递增的安全正整数。
- previous_publication_hash：上一发布记录的 publication_hash；首项引用初始 manifest 文件全部字节的 SHA-256。
- previous_generation_id：上一已发布 manifest 的 generation_id。
- manifest：完整 PublicationManifest，保持现有 generation_id、generation_path、generation_hash 字段。
- publication_hash：由 schema_version、publication_seq、previous_publication_hash、previous_generation_id、manifest 组成对象，计算其规范 JSON 加一个 LF 的 SHA-256。

文件名为 journal/publications/<sequence>.json。sequence 为左侧补 0 的 16 位十进制序号。文件使用 RFC 8785 规范 JSON 加一个 LF。拒绝重复键、BOM、多余字段、哈希错误、非连续序号与前驱不符。

代次 ID 和规范代次路径不能复用历史值。ID 与路径按 Windows 大小写不敏感规则比较；前驱字段仍须与上一记录原值一致。manifest 的 generation_path 不能是固定初始入口，也不能进入 journal/publications 保留命名空间。其他基线、段和证据同样不得占用该命名空间。

每项代次描述的 previous_generation_id 必须匹配发布记录。读取代次描述继续核对文件哈希、身份和引用结构。只有链尾代次的基线、段与证据文件参与本次业务恢复；历史代次描述中的旧数据引用不重新变成当前保护引用。

## 读取与上限

读取从固定初始入口开始，依次尝试确定的下一序号。只允许明确的 NtCreateFile 名称缺失、正常清理且没有关闭故障结束链；后端失效或其他读取故障不能按缺失忽略。存在但无效的下一项使读取停止并进入只读诊断，不跳过坏项，不扫描目录后选择最大文件名。

M1 最多接受 1024 项后续发布记录。单项最多 65536 字节，初始入口沿用 1048576 字节上限。初始入口与全部发布记录合计最多 16777216 字节；全部代次描述另限合计 16777216 字节。文件顺序读取并关闭，内存不保存全部原始字节。

读取可探测第 1025 项是否缺失；存在时返回 publication_limit。达到数量或字节上限后，已验证前缀继续供诊断，但禁止超限发布。发布前预核对新记录与新代次是否仍在预算内。M1 不自动删除、截短、重编号或重建发布链；后续容量升级按显式格式维护处理。

PublicationChainCursor 是纯内存游标。构造时验证并私存初始 manifest 与摘要。consume 验证下一记录的格式、哈希、前驱、代次唯一性和累计预算，全部通过后一次更新链尾。失败永久停止消费，snapshot 返回独立前缀副本，nextPath 不再开放。测试可调低数量与字节预算，不能超过 M1 上限。

游标只验证发布记录，不证明代次文件或日志已恢复。文件解析器负责验证代次描述，并将链尾交给 PublishedJournalReader。生产写入仍受发布、恢复与设备许可门禁控制。

## 文件解析器与装配

readPublicationChain(files,limits?) 顺序读取初始入口、各发布记录及其代次描述。返回值使用 ok 布尔判别。成功结果包含 publication、chain 和空 error。失败结果包含最后已验证的元数据前缀及具名 error；初始代次尚未通过时，前缀为空。error 保存阶段、路径、原始读取错误和独立关闭错误。

limits 复用游标的数量与发布字节预算，另含 max_generation_bytes。代次预算默认采用上述上限，测试只能调低。每次读取受单文件上限和剩余累计预算约束，最多多读 1 字节确认超限。累计预算超限返回 publication_limit。初始入口和每个描述均关闭成功后才解析。

每个后续代次必须与已接受记录的前代一致。初始代次沿用既有身份与前代约束。全部描述验证完成后，PublishedJournalReader 才读取链尾基线、段和证据。历史业务文件可以已按保留规则清理，读取器只验证历史描述的结构和哈希。

达到数量或发布字节上限后，只打开并关闭下一项来判断是否存在。明确缺失结束链；存在且正常关闭后返回 publication_limit。打开、读取或关闭故障保留原诊断。isPublicationFileMissing 统一提供严格缺失判断，并由旧发现退役复用。

readPublicationFile 接受可选的单文件字节上限，默认保持原值。上限在打开前验证。发布记录读取使用记录上限，代次描述使用单文件上限与剩余代次预算的较小值。数据引用统一拒绝发布记录保留命名空间。

成功解析另返回 provenance，包含链尾副本、按小写规范化的历史代次 ID 与路径、publication_bytes 和 generation_bytes。PublishedJournalReader 在报告尾片段前复制该来源。准备器通过原读取器与同一文件会话认领来源，不接受公开副本作为写入依据。

文件解析器保持只读。下一记录准备遵守[隔离后候选契约](<persistence.md#隔离后发布候选准备>)。生产发布与可写启动按后续依赖接入。

## 发布与恢复

发布方持有原目录独占权和绑定文件会话，从真实已验证读取器取得当前链尾。维护屏障固定刷盘边界，准备并同步新基线或替代段、新空活动段及不可变代次描述。准备器统一复核解析后的当前链尾，不能只比较初始 manifest。

新发布记录在 publications 内使用唯一候选名称。prepareTailPublication 与 prepareCompletePublication 私存成功结果、原来源和同一文件会话。公开结果及复制结果不能伪造发布凭据。统一入口 publishRecoveryPublication(prepared,files,storage_epoch) 只接受真实准备结果及同一会话。新尝试受理前验证 storage_epoch 为安全正整数，并小于 Number.MAX_SAFE_INTEGER。该范围与日志读取器一致，输入无效时保留待受理凭据。

每份凭据只允许一次发布尝试，受理后先标记 publishing，阻止并发或重复调用。发布前使用真实 PublishedJournalReader 重读原业务，要求仍为相同来源状态。尾隔离来源核对链尾、描述和完整隔离证据。完整前缀来源核对链尾、描述、活动段全部字节摘要与末记录边界。随后重读三个新候选及来源的附加文件。原基线与全部原业务引用也必须通过原读取器验证。

全部预核对通过后，协调器携带私存候选长度与 SHA-256，通过 publishCreateOnly 不覆盖改名到准确的下一序号。原记录和初始入口保持原位。明确未发布返回 unchanged；调用异常、结果不明或成功回执附带故障返回 uncertain。调用前的校验失败返回 unchanged，保留全部文件并停止该凭据。

发布后重新解析整链，核对私存 next_chain，再由真实读取器重建新代次。新发布描述及最后记录边界必须匹配私存依据。通过后返回 published 和真实读取器，供后续隔离与恢复提交使用。重读或比较失败返回 uncertain；凭据的后续调用继续返回 uncertain。已结束的其他凭据再次调用返回 unchanged/candidate_not_ready。

结果使用 PublicationStatus 闭合判别。只有 published 结果携带 reader，error 与 publication_error 为空。其他结果的 reader 为空；error 保存候选阶段、原始平台故障和独立关闭故障，publication_error 保存原日志或整链读取诊断。成功发布仍不开放设备许可，隔离与恢复提交继续遵守原门禁。

失败保留所有文件。结果不明时冻结写入；下一次启动只按完整、可验证的连续链确定状态。未发布候选不参与权威选择。新目录由初始化装配预建 publications；旧运行数据不自动迁移或补写。

## 完整前缀换代

prepareCompletePublication(reader,files,targets) 只接受完成 verified_prefix 的真实读取器。读取器私存发布描述、provenance、活动段总结与读取 epoch，来源绑定同一文件会话并只能认领一次。进行中、失败、尾片段或复制的读取器均不能认领该来源。输入或预核对失败后可从新的真实读取器重新准备。

准备期间，启动装配持有原目录独占权，旧活动段写入器已停止。目标复用 TailPublicationTargetsSchema 的新代次、活动段和随机发布候选字段。历史代次 ID、保护路径、记录数量和字节预算沿用同一规则。

原活动段非空时，以已验证的完整长度、SHA-256 和末边界加入新代次的 closed_segments。原字节和 segment_id 保持原值。空活动段不增加封闭引用。既有基线、封闭段和 source_evidence 保持原值。新活动段使用新 ID 和新路径，从原末边界的下一序号开始，原末边界为空时沿用原活动段的前驱。

准备器先重新读取全部原业务，核对来源，再独占创建、同步及重读三个候选。两种准备结果共用私存发布登记和协调器，来源校验由构造时固定的具体对象承担。发布后重读与边界比较沿用上述契约。成功读取器交接新段写入器，仍先保存待记录隔离与恢复记录，才能开放业务。

关键验证覆盖非空和空活动段、重复及复制来源、来源变化、受保护目标和历史代次复用。真实 Worker 验证原段封闭、新段恢复提交及再次重建。尾隔离发布与未知结果冻结继续回归。

## 保留与验证

初始入口、连续发布记录和全部代次描述保留，用于验证谱系。90 天业务清理按最新代次、受保护证据与权威基线判断。历史元数据保留谱系，已被新基线替代的业务详情仍可按 90 天规则清理。清理功能接入前，文件全部保留。

关键验证覆盖两次连续切换、独立哈希依据、前驱及代次拒绝、预算、失败冻结和副本隔离。文件装配另覆盖目标竞争、准备与改名前后退出、新段恢复提交及再次重建。每轮计数遵守[功能交付约定](<../../../AGENTS.md#功能交付与验证>)。
