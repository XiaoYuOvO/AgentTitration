# Windows 平台适配

## 范围与依赖

首版平台适配支持 Windows 10/11 x64、Node.js 24。Koffi 调用 Win32 API，运行依赖与上位机包共同发布。原生依赖加载和平台行为通过[工程验收](<../../../docs/spec/engineering-delivery.md>)后才开放真实设备操作。

平台端口包括运行目录身份、目录独占锁、设备身份与独占锁、进程启动和文件发布。领域与动作类不调用 Win32 API。

## 运行目录身份与锁

打开实际运行目录，使用 GetFinalPathNameByHandleW 与文件信息查询建立规范路径、卷标识和目录文件 ID。大小写、短路径、junction 和符号链接的文本差异不生成第二个目录身份。

服务在实际目录的 locks/service.lock 上使用 CreateFileW 获取独占文件句柄。句柄不允许共享打开，服务存活时持续持有。locks 目录和锁文件均拒绝重解析条目。平台以 OPEN_REPARSE_POINT 打开 locks 原条目，校验属性并保留句柄。锁文件路径由该句柄的规范路径构造。目录身份句柄同时保留，防止目录被重命名或替换。

锁文件可持续存在；独占权只由持有的系统句柄证明。进程正常退出、异常退出或被终止后，由操作系统释放句柄。锁文件的创建时间、内容和 PID 仅供诊断。

错误至少区分已占用、访问被拒绝、路径不存在和平台调用失败。获取失败的候选进程不写领域日志，不发布地址，不打开串口。未验证的文件系统或无法建立目录身份时，拒绝启动可执行服务并返回原因。

运行目录仍限定本机磁盘，部署要求见[运行目录](<runtime-directory.md>)。路径检查不能单独证明某目录未被云同步软件管理。

### 文件会话与持有凭据

文件会话绑定原 RuntimeLease 对象，另发进程内不透明会话凭据。每个原凭据同时只注册 1 个文件会话。复制或来自其他适配器的对象不能注册、关闭或使会话失效。目录仍有文件会话时，release 返回 platform_error 并保留全部句柄。

一旦开始释放目录句柄，原凭据不再接受文件会话。释放失败后可重试释放，不能恢复原凭据的使用。

正常关闭会话前，文件客户端先排空调用、关闭全部原生句柄并确认 Worker 正常退出。会话随后解除注册。会话失效标记不可清除；即使收到迟到关闭回执，目录持有凭据也保留至服务进程退出。旧会话回调不能修改后续持有者。

## 设备身份与独占

设备配置固定 Windows 设备实例 ID。首次配置时枚举串口，让用户选择 COM 口，再取得并保存对应实例 ID。当前 COM 口、USB 序列号与显示名称作为诊断信息，不代替设备实例 ID。

启动和重连时，通过 Windows 设备枚举匹配实例 ID，并解析当前端口。不存在、存在多个候选、身份无法核对或设备被替换时，保持未连接并报告配置要求。COM 编号相同不能代替身份匹配。

设备实例 ID 按 ASCII 字母转大写，其余字符保持不变，再以 UTF-8 编码计算 SHA-256。设备独占使用 Win32 全局互斥对象，名称为 Global\AT.Device.<hash>，hash 使用小写十六进制。所有运行目录与固件部署工具采用相同命名规则。

- 获取和释放由服务主线程上的平台适配器统一执行。
- 获取不等待，已占用时返回设备占用。
- 无权访问互斥对象时返回权限错误，不按空闲处理。
- 设备断开及重连期间继续持有设备独占权。
- 进程退出后由操作系统释放持有状态。
- 遗弃互斥对象只能证明原持有线程已结束，不能证明设备停止。

取得设备独占权后，再次核对实例 ID 与端口对应关系，随后以独占方式打开串口。端口打开失败不转向其他设备。服务重启后的状态核对和运动许可仍遵守 AT1。

Windows 枚举数据不是固件的协议身份。硬件更换或实例 ID 变化需在无依赖任务时明确修改配置，并重建物理参考。

## 独立服务进程

MCP 和 Host 桥接使用绝对 Node.js 路径、已安装包的服务入口及参数数组创建独立服务进程。运行目录显式传入；令牌不进入命令行。

子进程不继承 MCP stdio 或终端生命周期。输出写入服务自己的诊断目标，启动请求通过发现文件与认证接口观察结果。候选进程按[启动顺序](<runtime-directory.md#启动与发布顺序>)争取目录独占权。

Node 使用 detached 与 unref 请求创建独立进程。DSH Desktop 的作业对象、父进程退出和会话关闭需要实际验收。任务存活验收失败时，平台适配器改用 Win32 进程创建与句柄管理，并重新验证全部生命周期要求。

服务未取得独占权、恢复失败或启动超时时，返回具体状态。调用方不因等待结束而强制终止已有服务。

## 文件同步与原子发布

文件操作由单个专用 Node.js Worker 串行执行。Worker 使用 Koffi 同步调用 Windows 原生 API。Win32 调用失败后立即读取 GetLastError；NT 调用保留原始有符号 NTSTATUS。读写、刷盘和替换不占用服务事件循环；停止控制留在主线程。Worker 入口使用构建后的 ESM 文件，原生集成测试先构建再传入入口 URL。

文件客户端绑定原目录持有凭据，规则见[文件会话](<#文件会话与持有凭据>)。待处理请求含在途最多 32 个，输入与读取预算总额最多 16 MiB。单次读取最多 1 MiB。每次调用及会话启动、排空的截止时间为 30 秒。额度超限时返回 not_started。客户端保存单调时钟的绝对截止点，排队耗时计入本次调用。

派发前复核截止点。已过期的排队请求释放预算并返回 not_started，后续请求继续按队列处理。接收在途回执、启动回执和排空完成时同样复核截止点。超时回调尚未执行也不能接受迟到成功。已派发调用超时沿用会话冻结和 uncertain 规则；启动或排空超时保留目录登记。

Worker 意外退出或在途调用超时后，会话代次失效。主线程冻结文件端口，保留调用身份、路径、偏移、输入副本与哈希、最后阶段及故障。已派发变更返回 uncertain，未派发请求返回 not_started。迟到回执不能恢复会话。服务进入只读诊断，保留目录持有凭据至进程退出；同进程不自动重建后端。

RuntimePath 接受两种目录分隔符，先按段检查，再统一为正斜线。拒绝绝对路径、空段、点段、冒号、NUL、控制字符及 Windows 文件名禁用字符。路径段不得以空格或点结尾。CON、PRN、AUX、NUL、COM1–COM9、LPT1–LPT9 及其带扩展名形式不得使用；上标数字 ¹、²、³ 同样按保留设备名检查。

文件 Worker 从已核对的根句柄逐段相对打开内部目录，并保留父句柄。每次打开拒绝重解析项，根与父目录通过卷标识和文件 ID 核对。句柄的规范路径只作诊断，不能拼接后重新解析祖先路径。Worker 首次取得根句柄时，必须与原目录持有凭据核对对象身份。

权威追加等待文件同步成功。新文件在目标同目录创建唯一临时文件，写入、同步并重新读取校验后才发布。完整追加先核对文件长度与 expected_offset，再循环处理短写；零进展报错。部分写入或同步失败均报告 uncertain。

Windows 发布沿源文件句柄与已核对的父目录句柄执行。NtSetInformationFile 使用 RootDirectory 和单段 UTF-16 名称。create_only 使用不覆盖改名。规范相对父路径须精确匹配，平台仍核对实际父目录身份。

替换前将旧目标对象硬链接到同父目录的唯一 .publication-backup-UUID。备份保留旧对象及其元数据，不自动清理。新入口采用候选对象的元数据，不合并旧 ACL 或备用数据流。备份创建保持旧入口存在。

完整 replace_existing 仍须验证旧句柄共享与目标缺失语义。目标缺失时返回 unchanged，不转为首次发布。当前先接入不覆盖改名和硬链接原语；完整替换待原生验证后接入。目标状态与调用结果冲突时相对重开核对。

权威代次发布遵守[连续不可变发布记录](<publication-chain.md>)，仅使用同目录 create_only，不依赖 replace_existing。新记录目标已存在时拒绝，旧入口和旧记录保持原位。结果不确定时停止写入推进并进入恢复核对。发布成功后重读连续链，验证链尾内容、哈希和必要引用。完整替换原语仍供独立能力验证，不作为权威启动与清理的前提。

文件同步、目录项持久化及存储设备断电行为分别记录验证范围。操作系统调用成功不能作为任意硬件断电安全的承诺。所用文件系统未通过发布故障验收时，不开放依赖该保证的真实执行与自动清理。

ACL、杀毒软件或其他程序占用导致替换失败时，返回具体错误并保留证据。重试遵守操作截止时间；不得先删除旧权威入口来绕过占用。

### 只读文件会话

`startRuntimeReadSession({ownership,lease,worker_entry?})` 返回 FileResult 包装的 RuntimeReadSession。内部会话提供 open(path)、read(handle,{offset,max_bytes})、close(handle) 和 shutdown()，均返回 Promise<FileResult>。文件凭据复用 FileHandle，只接受当前会话发出的原对象。

主线程先向 WindowsRuntimeOwnership 登记原 lease，再启动 Worker。生产入口取构建后的 read-session-worker.js，测试可传入入口 URL。Worker 先打开 canonical_path 并登记根句柄，再核对卷、目录文件 ID 和本机 NTFS。内部路径沿原父句柄逐段打开。

只读会话复用上述请求、读取预算与截止时间。另限同时打开 32 个文件、持有 1024 个原生句柄及每条路径 64 段，根句柄计入总数。资源不足时先拒绝打开。

内部协议使用 version=1、随机 generation 和递增 request_id，启动使用 request_id=0。请求操作为 open、read、close、shutdown。响应 kind 为 ready、opened、read、closed、drained、fault 或 invalidated。数据字段仅包含路径、文件编号、字节、EOF、故障与排空计数。原生指针和进程内凭据不跨线程。

Worker 使用同步 ReadSessionBackend，提供 start、open、read、close、shutdown 和 status。open 返回内部文件编号。status 保存 invalidated、held_handles 与 retained_attempts。文件编号关联原句柄和全部父句柄。读取返回独立的精确长度 Uint8Array；关闭按叶到根执行。

普通打开或读取失败返回 fault。部分打开后先清理已有子句柄。关闭失败、原语失效或无法确定结果时，整个会话失效并保留现场。只读故障的 write_outcome 为 not_started。NT 故障的 platform_code 保留原 NTSTATUS，DOS 码补入 message。

shutdown 停止受理并排空已有请求，再关闭全部文件、父目录和根句柄。只有 drained 的两个计数均为 0，且 Worker 以 0 退出后，主线程才解除文件会话登记。启动失败也按该证明清理。已派发超时、协议失败或异常退出使原会话失效；Worker 与隔离现场由强引用保留。

关键功能测试覆盖真实 Worker 的多段 Unicode 文件读取、偏移与 EOF，以及关闭后解除目录持有。另验证错误目录身份不会读取文件。测试按[功能交付约定](<../../../AGENTS.md#功能交付与验证>)计数，最多 3 轮未收敛就暂停协商。

### 文件追加会话

`startRuntimeAppendSession({ownership,lease,worker_entry?})` 返回 FileResult 包装的 RuntimeAppendSession。会话保留只读 open、read、close、shutdown，另提供 createExclusive、openExisting(path,mode)、appendFull 和 sync。签名复用 AtomicFilePort 的对应方法。会话通过下述 publishCreateOnly 提供首次发布。完整 publishPrepared 仍待替换能力接入，当前会话不作为完整 AtomicFilePort。

只读与追加会话共用一个 Worker 客户端和队列。Worker 启动参数新增可选 writable，缺省为 false；追加入口显式设置 true。只读入口仅返回只读方法。后端 createReadSessionBackend(identity,writable=false) 增加 createExclusive、openExisting、appendFull、sync，写方法同时检查会话权限和文件模式。文件编号关联父链与写权限。

内部协议 version=1 增加 create、append、sync 操作；open 增加可选 mode，缺省为 read。append 携带文件编号、expected_offset 和字节，响应 appended 保存 start_offset/end_offset；create 沿用 opened，sync 返回 synced。输入字节在受理入队时复制，计入 16 MiB 总预算。客户端保留在途变更的输入哈希和文件路径，失效时与请求、最后阶段及故障共同保留。

创建和追加沿原父句柄逐段打开。createExclusive 使用 FILE_CREATE，已存在即失败。append 使用 FILE_OPEN，不创建或截断。可写句柄允许其他读取，拒绝其他写入与删除共享。同步原语 createFileWriteWin32Api 提供 appendFull 与 sync，复用既有长度查询。完整追加先核对文件长度与 expected_offset，再设置偏移并循环 WriteFile；短写继续，零进展失败。sync 调用 FlushFileBuffers。

写入前发现偏移不符时返回 not_started，允许继续使用会话。调用 WriteFile 后无法确认完整结果，或同步失败时返回 uncertain，并使后端和客户端失效。输入与原句柄继续保留。主线程已派发 create、append 或 sync 的超时、发送失败及异常退出按 uncertain 返回；未派发请求仍为 not_started。正常关闭仍要求排空零计数与 Worker 正常退出。

关键功能验证只覆盖真实创建、追加、同步和重读，以及偏移拒绝后按正确偏移继续。Worker 验证输入副本和既有文件追加，保留只读会话主路径回归。验证轮数沿用功能交付约定。

### 受控子目录准备

RuntimeAppendSession 新增 ensureDirectory(path): Promise<FileResult<void>>。调用绑定原 lease 与追加会话，只读会话保持原接口。路径使用 RuntimePath 规则，只准备最后一级，全部父目录须已存在。恢复装配在验证旧运行目录后准备 journal/publications，init 和只读启动仍不补写旧目录。

Worker 沿已核对根句柄逐段打开父目录，拒绝重解析项。最后一级使用 ensure_directory 原语，通过 FILE_OPEN_IF 创建或打开目录。既有普通目录保持内容原值；普通文件和重解析项拒绝。原语的目录访问权、同步及重解析打开选项与 directory 相同，创建处置为 FILE_OPEN_IF=3。

成功路径取得本次目录与父链，关闭叶到根全部临时句柄后才返回。目录句柄不向调用方登记。目录准备遵守文件数、原生句柄数及路径段额度。原生成功后无法验证属性或关闭句柄时，结果为 uncertain，后端保留现场并停止调用。明确的原生打开失败先清理本次父链，再返回 not_started。既有文件与目录不删除或替换。

协议 version=1 增加 ensure_directory 请求和 directory_ready 成功回执。请求仅携带路径。Worker 与客户端回执均接入静态完整处理器表。该请求属于变更，沿用队列、截止时间和失效规则。已派发但无法确认的调用返回 uncertain。排队未派发返回 not_started。正常结束仍须确认零句柄与 Worker 正常退出，才解除原 lease 登记。

关键验证覆盖真实 Worker 的 Unicode 目录创建、重复调用、既有内容保留及后续候选创建。失败验证覆盖既有文件、缺失父目录、重解析祖先与非法路径。只读后端拒绝目录准备；消息状态机验证成功回执、失配及已派发超时。原相对打开与追加主路径继续回归。

### 真实 Worker 首次发布

CreateOnlyPublicationPort 定义 publishCreateOnly({source_path,target_path,expected_source?})。结果复用 PublicationResult。RuntimeAppendSession 提供该方法，只读会话保持原接口。此入口用于首次发布和原实例发现入口撤销，不开放已有目标替换。expected_source 包含 byte_length 与 sha256，长度范围为 0 至 1048576 字节。省略时保持原发布行为。

源和目标先通过 RuntimePath 校验。规范父路径必须逐字相同，源和目标名称必须不同。调用方先完成候选同步与重读验证，并关闭原候选句柄。发布成功后，调用方重新读取入口，验证内容和全部引用。

Worker 将源作为 publication_file 沿原根句柄逐段打开，并保留父链。源句柄拒绝 WRITE 与 DELETE 共享。目标使用同一父句柄和单段名称。临时源凭据计入 32 个文件额度，目标检查另预留 1 个句柄额度。目标父目录由初始化装配预建。

提供 expected_source 时，Worker 在目标检查前通过原 publication_file 源句柄分块读取。每次最多读取 65536 字节，并核对长度、EOF 和 SHA-256。核对与改名使用同一个源句柄，父链保持打开。内容不符返回 SOURCE_CONTENT_MISMATCH，目标检查和改名均不执行。已知读取故障保留原错误，按 not_started 返回；异常读取结果冻结会话并保留现场。正常拒绝先关闭本次句柄。

发布前相对打开目标。存在目标时，关闭本次句柄并返回 unchanged。只有明确的 STATUS_OBJECT_NAME_NOT_FOUND 才允许继续。其他打开故障保留原错误并按未开始返回。调用 renameNoReplace 后，即使并发创建目标，也由不覆盖语义保护已有条目。

正常完成后关闭全部临时句柄，再返回 published。明确的名称冲突关闭句柄后返回 unchanged，候选保持原值。其他原生改名错误、未决或异常结果按 uncertain 冻结会话。改名成功后的关闭失败同样冻结，不返回已确认成功。失效时保留源凭据、父链与调用现场。原生故障保存 NTSTATUS 和补充 DOS 码。

协议 version=1 的 publish_create_only 输入包含两个路径和可选 expected_source。客户端在入队前复制源期望，Worker 保留完整字段。成功响应为 published。请求按变更操作沿用总截止时间与队列额度。已派发后超时、协议失败或 Worker 异常退出返回 uncertain；未派发请求返回 not_started。客户端以这两类故障分别映射 uncertain 与 unchanged。

Worker 请求与客户端回执分别使用静态完整处理器表。后端排空状态同时统计相对打开与发布原语的保留调用。只有全部句柄关闭且 Worker 正常退出后，才解除目录持有。

关键验证覆盖真实 Worker 的 Unicode 不覆盖发布、既有目标保护及同父目录要求。初始化引用经候选准备后首次发布，再用 PublishedJournalReader 重建。原追加与只读主路径保留回归。验证计数遵守功能交付约定。

### 原生文件原语

同步原语只供文件 Worker 和原生验证调用。既有绝对路径打开入口用于首次取得根及原生验证；内部路径使用父句柄相对打开。Worker 核对根身份、父句柄登记与会话代次，原语只处理一个路径段。

`createNtRelativeFileApi(native?)` 返回同步适配器。native 省略时使用真实 NT 绑定；测试可注入同一绑定接口。绑定分配调用对象，提供 invoke、handle、release，并提供属性查询、关闭和 NT 错误转换。invoke 返回 NTSTATUS，handle 只在同步成功后读取，release 释放整次调用的稳定内存。

适配器的 `openChild(parent, single_name, kind)` 接收进程内 Win32Handle，kind 为 directory、ensure_directory、read_file、append_file、create_file、publication_file 或 publication_target。single_name 必须通过 RuntimePath 检查，且只能包含一段。名称 UTF-16 字节数加 2 字节终止符不得超过 USHORT 上限。非法或超长名称在任何原生分配前抛出 RuntimePathError。父句柄由调用方持有，子句柄归当前适配器登记。

openChild 返回以下联合结果。fault 的 operation 区分原生打开、属性检查和条目拒绝。ntstatus 保留 NtCreateFile 返回值；非 NT 失败可为 null。dos_code 为补充的 Windows 错误码，可为 null。

| status | 字段与含义 |
|---|---|
| opened | handle、ntstatus；子句柄已登记且通过属性检查 |
| fault | operation、ntstatus、dos_code；本次失败，适配器仍可使用 |
| backend_invalidated | reason、ntstatus；后端失效，停止新打开并保留现场。尚无返回状态时 ntstatus 为 null |

`close(handle)` 只接受当前适配器登记的原对象。关闭成功才移除登记；失败保留句柄并抛出原平台错误。适配器失效后不关闭或释放现场。`status()` 返回 invalidated、held_handles 与 retained_attempts，供排空核对。retained_attempts 统计仍保留原生参数的隔离调用。正常结束只适用于未失效实例，调用方先关闭全部子句柄，再关闭父句柄。实例失效时，即使 held_handles 为 0，也不得释放父句柄或目录持有凭据。

相对打开使用 NtCreateFile，OBJECT_ATTRIBUTES.RootDirectory 为原父句柄。ObjectName 仅保存单段 UTF-16 名称，Attributes 不设 OBJ_CASE_INSENSITIVE。CreateOptions 包含 FILE_OPEN_REPARSE_POINT 与 FILE_SYNCHRONOUS_IO_NONALERT，并按 kind 选择目录或非目录标志。DesiredAccess 均包含 SYNCHRONIZE 与读取属性。额外访问权与共享方式由下表规定。

| kind | CreateDisposition | 额外访问权 | ShareAccess |
|---|---|---|---|
| directory | FILE_OPEN | FILE_TRAVERSE | 读写 |
| ensure_directory | FILE_OPEN_IF | FILE_TRAVERSE | 读写 |
| read_file | FILE_OPEN | FILE_READ_DATA | 读写 |
| append_file | FILE_OPEN | FILE_READ_DATA、FILE_WRITE_DATA | 只读 |
| create_file | FILE_CREATE | FILE_READ_DATA、FILE_WRITE_DATA | 只读 |
| publication_file | FILE_OPEN | FILE_READ_DATA、DELETE | 只读 |
| publication_target | FILE_OPEN | FILE_READ_DATA | 读与删除 |

打开成功后，适配器先登记返回句柄，再复用属性查询。重解析项或 kind 不符时拒绝并尝试关闭；关闭失败保留登记并使后端失效。属性查询失败也先尝试关闭，关闭成功返回 fault。NT 失败保留原始 NTSTATUS，RtlNtStatusToDosError 仅补充诊断。非 pending 返回以函数返回状态为准，不用 IOSB.Status 覆盖。

原生结构遵守 x64 ABI，不使用 pack。布局必须通过 Koffi sizeof、alignof 与 offsetof 断言。

| 结构 | sizeof、alignof | 字段偏移 |
|---|---|---|
| UNICODE_STRING | 16、8 | Length=0、MaximumLength=2、Buffer=8 |
| OBJECT_ATTRIBUTES | 48、8 | Length=0、RootDirectory=8、ObjectName=16、Attributes=24、SecurityDescriptor=32、SecurityQualityOfService=40 |
| IO_STATUS_BLOCK | 16、8 | Status 与 Pointer 联合偏移 0，Information=8 |

NTSTATUS 使用 int32，ULONG 使用 uint32，USHORT 使用 uint16，ULONG_PTR 使用 uintptr。OBJECT_ATTRIBUTES.Length 使用结构实际大小。名称长度以 UTF-16 字节计，Length 不含终止符；MaximumLength 包含分配空间，二者不得超出 USHORT。

原生内存采用[公共分配登记要求](<../intent/004-native-allocation-scope.md>)。NativeAllocationScope 位于平台适配层，每次原生调用创建独立实例。类提供以下方法：

| 方法 | 契约 |
|---|---|
| allocate(type, length=1) | 沿用 Koffi 分配参数，返回并登记成功分配的指针 |
| release() | 按逆序调用 koffi.free，每项成功后才移除登记 |

release 抛错时立即向调用方传播异常。失败项和未释放项继续登记，已经释放的项目不再登记。公共类只管理本次调用分配的内存；句柄所有权、状态判断与后端隔离由适配器负责。

相对打开通过 allocate 分配 HANDLE 输出槽、IOSB、OBJECT_ATTRIBUTES、UNICODE_STRING 和名称区。HANDLE 槽预置 null。调用对象通过闭包或持有字段关联内存管理实例。传递 release 回调时保持实例方法的调用对象。

同步终态处理完成后，由调用方决定释放时机。STATUS_PENDING、结果不明和隔离状态继续保留现场。公共类不引入 finally、using 或垃圾回收回调驱动的自动释放。分配失败与清理失败沿用各适配器的异常路径，不合并异常策略。

STATUS_PENDING 为 0x103，必须先于 NT_SUCCESS 判断。首片不等待 pending，也不假定输出句柄此时有效。适配器将整个调用隔离，保留上述全部内存和已登记句柄，并返回 backend_invalidated。进程级强引用登记保留调用对象与父句柄，丢弃适配器对象不能释放现场。原生调用或句柄解码抛错时，同样使后端失效并保留调用现场。成功状态返回 null、0 或 INVALID_HANDLE_VALUE 时也隔离调用。属性拒绝后的关闭失败在 reason 中同时保留原故障与清理失败依据。

失效状态不可清除，迟到完成不恢复后端。超时或取消请求不能证明 I/O 已完成；同进程不得重建后端或终止 Worker 来释放目录持有凭据。隔离内存保留至进程退出。

只读句柄继续复用既有属性、文件长度和有界读取原语。文件长度先按 64 位读取，转换前检查安全整数范围。读取使用 SetFilePointerEx 与 ReadFile，返回实际字节与 eof。偏移、读取上限及两者之和必须是非负安全整数，读取上限不得超过 1 MiB。

原生验收覆盖布局、普通目录与文件、Unicode 名称及非法单段。重解析项、大小写双名和父句柄失效分别测试。祖先改名并在旧名放置替身后，只能读取原对象或明确失败。未决调用用注入验证延迟回写时不释放、不关闭、不复活。无法稳定制造真实 STATUS_PENDING 时，验收记录必须明确原生 pending 尚未覆盖。

### 父句柄相对发布原语

createNtPublicationApi(native?) 提供 renameNoReplace(source,parent,name)、linkNoReplace(existing,parent,backup_name) 和 status。source、existing 与 parent 均由调用方持有。publication_file 沿既有相对打开入口取得，增加 DELETE 访问权。发布前先同步并校验候选，关闭原追加句柄后再打开发布句柄。

NtSetInformationFile 的 FileRenameInformation=10 用于不覆盖改名。FileLinkInformation=11 用于不覆盖硬链接，ReplaceIfExists 均为 false。RootDirectory 为原父句柄，FileName 只有一个已校验名称段。x64 布局检查 flag=0、RootDirectory=8、FileNameLength=16、FileName=20，结构 sizeof 与 alignof 须实际断言。名称长度按 UTF-16 字节计算。

nt-publication-native 通过独立 NativeAllocationScope 分配 IOSB 与信息区。allocate(source,parent,name,kind) 返回 invoke 与闭包绑定的 release。kind 包括 rename_no_replace、link_no_replace 和扩展替换。

调用前登记借入句柄与参数，同步完成后由原流程释放。分配清理失败时，进程级强引用记录保留 source、parent、name、kind、memory、cause 和 cleanup。记录分别保存分配阶段异常与清理异常。隔离登记继续持有调用对象及其内存管理实例，丢弃调用方引用不能提前释放现场。

返回结果为 completed(ntstatus)、fault(operation,ntstatus,dos_code) 或 backend_invalidated(reason,ntstatus)。非 pending 以返回 NTSTATUS 为准。pending、调用异常或释放结果不明时不可逆隔离。进程级强引用保留参数、源文件与父句柄，调用方也保留父链。status 保存 invalidated 与 retained_attempts。

原语不把 fault 自动转换为 unchanged。完整发布编排仍须相对重开核对目录项。发布句柄关闭前不重新打开拒绝 DELETE 共享的读句柄。关键原生验证限 2 项：Unicode 不覆盖改名及冲突保持；旧对象硬链接备份与原字节一致。该验证不代表完整替换或断电安全通过。

### 保留旧目标句柄的替换能力验证

renameReplacePosix(source,parent,name,existing) 只验证父句柄相对替换的本机能力。完整 replace_existing 保持未接入。验证期间由测试独占目录，不允许其他程序修改目录项。

源候选使用原 publication_file。旧目标通过 publication_target 相对 FILE_OPEN，访问权为 0x00100081，共享为 READ|DELETE=0x5。该目标句柄拒绝 WRITE，省略 DELETE 访问权。旧目标预先打开失败时不调用硬链接或替换。取得旧目标后先建立唯一硬链接备份，再调用扩展改名。旧目标句柄一直保留到调用终态。

rename_replace_posix 使用 FileRenameInformationEx=65、ULONG Flags=3。两个标志为 REPLACE_IF_EXISTS 与 POSIX_SEMANTICS。旧的 BOOLEAN 结构和不覆盖行为保持原值。扩展结构通过独立 ABI 查询验证 sizeof、alignof 和偏移。未决或异常现场另保留 existing，直到进程退出。

本机能力由 2 项真实功能验证。成功路径验证旧句柄读旧字节、新入口读新字节、备份保留旧字节。缺失路径只验证预先打开拒绝，候选保留且不创建入口。同一功能累计验证次数保持连续。失败时返回原始 NT/DOS 结果，不改为成功或切换算法。

publication_target 允许 DELETE 共享，有权限的外部程序可以改名或删除目录项。父目录句柄与服务独占 lease 不锁定子名称。Flags=3 允许目标缺失时插入，也不比较旧 FileID。预先打开检查只证明当时存在。能力验证不能证明目标名称始终绑定旧对象，也不能证明完整 AtomicFilePort 或断电安全。

调用依据见 [NtCreateFile](<https://learn.microsoft.com/en-us/windows/win32/api/winternl/nf-winternl-ntcreatefile>)与 [IO_STATUS_BLOCK](<https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/wdm/ns-wdm-_io_status_block>)。发布结构见 [FILE_RENAME_INFORMATION](<https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information>)和 [FILE_LINK_INFORMATION](<https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_link_information>)。信息类编号按 [FILE_INFORMATION_CLASS](<https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/wdm/ne-wdm-_file_information_class>)使用。稳定内存依据 Koffi 随包文档的 Stable pointers 条目。

## 平台验收

| 场景 | 必需结果 |
|---|---|
| 多个进程同时启动同一目录 | 最多一个持有目录独占权 |
| 同一目录的路径别名 | 取得同一实际目录身份，不能绕过独占 |
| 进程异常退出 | 句柄与互斥持有状态释放，遗留文件不阻止新持锁启动 |
| 不同目录争用一个设备 | 最多一个设备所有者 |
| USB 断开与重连 | 原服务持续持锁，按实例 ID 匹配新端口 |
| COM 编号复用 | 身份不匹配时不连接替代设备 |
| 互斥对象权限不足 | 明确报错，不接管设备 |
| MCP 或 DSH 会话退出 | 已受理任务由独立服务继续处理 |
| 发现与权威入口替换中断 | 恢复只使用可验证的发布状态 |
| 文件占用、磁盘满与同步失败 | 保留原依据，关闭无法保证的写入推进 |

验收记录保存 Windows 版本、Node/Koffi 版本、文件系统、启动宿主和故障注入位置。原生依赖可加载与上述行为通过验收分别记录。
