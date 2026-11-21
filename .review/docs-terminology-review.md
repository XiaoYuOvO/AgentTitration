# 文档用语与词汇审阅报告

审阅范围：`docs/`（29 个文件）与 `shared-service/docs/`（441 个文件），共 470 个文档文件（只读审阅）。

> 说明：像“刷盘”“落盘”“幂等”“保活”“判别联合”“圈复杂度”“原子发布”等符合开发习惯的词已排除。

---

## 一、词汇表已定义、但偏离开发常用习惯的词汇

> 以下词汇已在 [at1-glossary.md](<../docs/spec/at1-glossary.md>) 中正式定义并向全仓扩散。若决定替换，需先修订词汇表再全局同步。

| 原词 / 短语 | 典型出现位置 | 建议替换词 | 判断与替换依据 |
|---|---|---|---|
| **线协议 / 线编码 / 线上** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L5>)、[pico-protocol.md](<../docs/spec/pico-protocol.md#L24>)（“线上采用 ASCII 子集”）、[at1-engineering.md](<../docs/spec/at1-engineering.md#L32>) | **传输协议 / 报文编码 / 报文中（传输层）** | `wire protocol / on the wire` 直译。**高危歧义**：中文开发中“线上”默认指生产环境（Production），用于描述串口报文极易误解。 |
| **新鲜快照**（及衍生：新鲜查询、新鲜状态、新鲜校验值、新鲜参考） | [at1-glossary.md](<../docs/spec/at1-glossary.md#L153>)、[water-position-query.md](<../shared-service/docs/spec/water-position-query.md#L1>)（全仓 120+ 处） | **最新快照 / 实时查询 / 当前状态 / 一次性校验值（nonce）** | `fresh` 字面直译。中文后端与嵌入式开发通常用“最新”“实时”“未过期”，不用“新鲜”修饰数据或查询。 |
| **门禁**（操作门禁、通信门禁；及衍生：业务门禁、派发门禁、空针筒门禁） | [at1-glossary.md](<../docs/spec/at1-glossary.md#L74-L75>)、[docs/README.md](<../docs/README.md#L63>)（全仓 270+ 处） | **前置校验 / 准入检查 / 守卫条件（Guard）** | `gate` 直译。开发中“门禁”通常指物理门禁或 CI 质量门禁，泛化到“空针筒门禁”“恢复门禁”偏离常规表达。 |
| **信封**（及混用的：日志壳、记录壳、外壳） | [at1-glossary.md](<../docs/spec/at1-glossary.md#L129>)、[persistence.md](<../shared-service/docs/spec/persistence.md>)、[recovery-state.md](<../shared-service/docs/spec/recovery-state.md>) | **协议帧头 / 消息头 / 日志外层公共字段** | `envelope` 直译，串口协议惯称“帧头/协议头”；且 `shared-service/docs` 内部又混用“日志壳/外壳”，口径不统一。 |
| **通信代次 / 存储代次 / 剂量纪元** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L152>)、[refill-vision-window.md](<../shared-service/docs/spec/refill-vision-window.md#L3>)（全仓近 500 处） | 统一为 **会话纪元（epoch） / 存储世代 / 加液轮次（窗口版本）** | `epoch / generation` 直译。“代次”偏生物育种词汇；且同仓对 `epoch` 混译为“代次”和“纪元”，建议统一。 |
| **输出堵塞** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L94>)、[at1-control.md](<../docs/spec/at1-control.md#L25>) | **输出阻塞 / 发送阻塞 / 写缓冲满** | 系统与嵌入式开发通称为“阻塞（blocking）”，“堵塞”偏交通或管道用语。 |
| **证据依据** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L179>)（`basis、证据依据`） | **证据来源 / 数据来源** | “证据”与“依据”同义叠加，语意重复。 |
| **坏帧 / 坏行** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L90>)、[implementation-plan.md](<../docs/spec/implementation-plan.md#L144>) | **损坏帧（非法帧） / 损坏记录（非法行）** | 偏口语简写，正式协议与存储规格常用“损坏帧/非法记录”。 |
| **显式处置 / 待处置** | [at1-glossary.md](<../docs/spec/at1-glossary.md#L85>)、[reconciliation.md](<../docs/spec/reconciliation.md>) | **人工干预（intervention） / 故障处理** | “处置”偏行政或应急公文语体；且事件名本身叫 `intervention_changed`，译作“人工干预/故障处理”更贴合开发习惯。 |

---

## 二、高频重灾区：过度压缩的自造词与内部黑话

> 主要集中在 `shared-service/docs/` 和 [docs/README.md](<../docs/README.md>)，通过单字前缀硬拼或省略中心词压缩字数，导致脱离源码难以理解。

| 原词 / 短语 | 频次与典型位置 | 建议替换词 | 判断与替换依据 |
|---|---|---|---|
| **私存**（私存重算、私存基值、私存副本、私存凭据） | 约 680+ 次 / 300 文件；如 [add-batch-finish.md](<../shared-service/docs/spec/add-batch-finish.md#L33>)、[persistence.md](<../shared-service/docs/spec/persistence.md>) | **内部私有状态 / 写入器内部存储 / 持久化状态** | “私存”在中文里常带“私自藏匿”含义，非软件工程词，系 `private store` 过度缩写。 |
| **候选 / 纯候选 / 草稿**（空候选、物理候选、替换候选、候选残留、落盘草稿、端口草稿） | `候选` 1300+ 次、`草稿` 220+ 次；如 [docs/README.md](<../docs/README.md#L59-L63>)、[persistence.md](<../shared-service/docs/spec/persistence.md>)、[recovery-state.md](<../shared-service/docs/spec/recovery-state.md>) | 按语义拆分：**状态转移结果 / 待提交变更（提案）**、**临时文件**、**历史参考值（待确认估计值）** | 将 `candidate / draft` 泛化套用到状态机输出、事务变更集、临时文件、回退值等多种对象上，产生“空候选”“排液泵候选”“落盘草稿”等怪异搭配。 |
| **纯 X 前缀**（纯检查、纯预检、纯推进、纯准备、纯进度、纯门禁、纯结算） | 约 180+ 次；如 [service-add.md](<../shared-service/docs/spec/service-add.md#L13>)、[m1-contracts.md](<../shared-service/docs/spec/m1-contracts.md>) | **无副作用预检 / 只读校验 / 无 I/O 状态推进 / 仅内存计算** | “纯函数”是标准术语，但把“纯”强行前缀到任意动词/名词上，无法一眼分辨是“无 I/O”“不落盘”还是“不发设备命令”。 |
| **原 X 前缀**（原期限、原预留、原终态、原事实、原回执、原业务、原源句柄、原鲜日志） | 约 700+ 次；如 [add-driver.md](<../shared-service/docs/spec/add-driver.md#L17>)、[add-dispense-valve.md](<../shared-service/docs/spec/add-dispense-valve.md#L31>)、[runtime-directory.md](<../shared-service/docs/spec/runtime-directory.md>) | 按原义展开：**既定截止时间（deadline）**、**原始终态（raw terminal）**、**原始事件日志**、**对应预留记录**、**原有业务数据**、**同一个源文件句柄**、**原新建日志规则** | 单字“原”混载了 `raw / original / existing / previous / corresponding` 五种含义，且衍生出“原源句柄”“原鲜日志”等拗口词。 |
| **父 X 前缀**（父完成、父推进、父驱动、父收尾、父添加、父 Done） | 约 340+ 次；如 [docs/README.md](<../docs/README.md#L62-L79>)、[clean-parent-advance.md](<../shared-service/docs/spec/clean-parent-advance.md#L5>) | **主动作完成 / 顶层动作驱动 / 推进上层动作阶段 / 动作收尾** | 省略中心词“动作”，直接把树结构词“父”拼在动词或枚举值前，不符合工作流/状态机表达习惯。 |
| **两实体 / 双实体 / 三实体** | 约 440+ 次；如 [add-intake-driver.md](<../shared-service/docs/spec/add-intake-driver.md#L31>)、[docs/README.md](<../docs/README.md#L59-L63>) | **跨实体原子提交**（或直接写出：**任务与设备联合提交 / 任务、设备与库存联合提交**） | 用数字量词做定语（且“两/双”混用），掩盖了具体涉及的聚合根，不符合后端事务建模表达。 |
| **零 X 前缀**（零发送、零写入、零选量、零位移推进、零进展、零工厂） | 约 400+ 次；如 [clean-driver-core.md](<../shared-service/docs/spec/clean-driver-core.md#L29>)、[windows-platform.md](<../shared-service/docs/spec/windows-platform.md>) | **不发送设备命令 / 无持久化写入 / 原位推进（无需移动） / 读写返回 0 字节** | `zero-send / zero-progress` 生硬直译，中文文档习惯用“无/不触发”，如“零发送地进入”语法明显不自然。 |
| **尾隔离 / 尾片段 / 完整前缀换代** | 约 55 次；如 [persistence.md](<../shared-service/docs/spec/persistence.md>)、[publication-chain.md](<../shared-service/docs/spec/publication-chain.md>) | **不完整尾部隔离（损坏尾部截断） / 尾部残片 / 完整前缀日志轮转（代次切换）** | 过度压缩黑话，“尾隔离”脱离上下文不知所云，“换代”多用于硬件迭代而非日志轮转。 |
| **首片 / 本片 / 该片 / 当前片** | 见 [m1-contracts.md](<../shared-service/docs/spec/m1-contracts.md>)、[persistence.md](<../shared-service/docs/spec/persistence.md>)、[windows-platform.md](<../shared-service/docs/spec/windows-platform.md>) | **首期实现 / 本阶段 / 当前迭代范围** | 垂直切片（vertical slice）简写，在后端文档中易与数据分片（shard / chunk）混淆。 |
| **闭段** | 见 [persistence.md](<../shared-service/docs/spec/persistence.md>)、[task-log-query.md](<../shared-service/docs/spec/task-log-query.md>) | **已关闭日志段 / 归档段**（或与同仓已用的“封闭段”统一） | `closed segment` 过度压缩，单看生僻且仓内不统一。 |
| **选量 / 精确选量 / 分数余液 / 满份 / 部分份 / 续批 / 清旧** | 见 [docs/README.md](<../docs/README.md#L63-L117>)、[dropwise-batch-finish.md](<../shared-service/docs/spec/dropwise-batch-finish.md#L21>) | **目标液量（本次分配量） / 不足单份的余液（零头余液） / 完整单份 / 拆分份 / 继续当前批次 / 清除旧截止时间** | “分数余液”为 `fractional residue` 直译，易误解为“得分/比例”；“部分份续批”“清旧期限”压缩过度。 |
| **合法哈希篡改** | 约 150+ 次；如 [add-batch-finish.md](<../shared-service/docs/spec/add-batch-finish.md#L35>) | **哈希校验通过但业务字段被篡改的日志** | 语法压缩过头，表面读起来像“允许合法地篡改哈希”，表意反直觉。 |
| **排队旧候选 / 旧候选换新身份 / 退为未知候选** | 约 130+ 次；如 [add-inspection-commit.md](<../shared-service/docs/spec/add-inspection-commit.md#L45>)、[add-dispense-lift.md](<../shared-service/docs/spec/add-dispense-lift.md#L23>) | **已入队的过期提交 / 更换幂等键重提交的过期变更 / 降级为未知态（保留原值作参考）** | 电报体黑话，未读源码难以理解实际状态机与并发控制语义。 |
| **单层在途 / 空进度 / 空开始 / 同值 / 逐值 / 基值** | 见 [standalone-clean-dispense-valve.md](<../shared-service/docs/spec/standalone-clean-dispense-valve.md#L17>)、[add-driver.md](<../shared-service/docs/spec/add-driver.md#L5>) | **单级在途（无子阶段） / 未初始化进度 / 深度相等（逐字段一致） / 变更前快照（基线值）** | “空开始”“同值/逐值”为生硬缩写，“基值”易与配置基准值混淆。 |
| **单加水 / 单添加 / 单振荡 / 单滴加 / 单 Start / 单独立清洗** | 见 [docs/README.md](<../docs/README.md#L62-L140>)、[m1-contracts.md](<../shared-service/docs/spec/m1-contracts.md>) | **单动作加水任务 / 仅含 Start 的任务 / 独立清洗任务** | 过度省略中心词，“单独立清洗”读感尤为拗口。 |
| **逐根写入器 / 拆粘帧 / 推造 / 补造** | [schema-index-generation.md](<../docs/impl/schema-index-generation.md#L5>)、[at1-engineering.md](<../docs/spec/at1-engineering.md#L126>)、[m1-contracts.md](<../shared-service/docs/spec/m1-contracts.md>) | **按顶层 Schema 流式写入器 / 拆包与粘包（分帧与粘帧） / 反推 / 自动补全（伪造）** | 均属自造缩写或生造动词，不符合中文研发常用搭配。 |

---

## 三、生硬英文直译 / 翻译腔

| 原词 / 短语 | 典型出现位置 | 建议替换词 | 判断与替换依据 |
|---|---|---|---|
| **旧发现退役 / 退役文件** | [runtime-directory.md](<../shared-service/docs/spec/runtime-directory.md>)、[service-discovery.md](<../docs/spec/service-discovery.md#L27>) | **清理（归档）过期服务发现文件 / 已归档的旧发现文件** | `retire stale discovery` 逐字直译，将“发现”直接当名词并与“退役”搭配极为生硬。 |
| **幸存证据 / 幸存的内存证据** | [at1-control.md](<../docs/spec/at1-control.md#L198>)、[execution-records.md](<../shared-service/docs/spec/execution-records.md>) | **存留的证据 / 进程内尚存的内存记录** | `surviving` 直译，“幸存”通常修饰生命体，修饰日志/内存记录属于典型翻译腔。 |
| **忙碌调用 / 解除忙碌** | [add-driver.md](<../shared-service/docs/spec/add-driver.md#L19-L44>) | **并发重入调用（拒绝重入） / 释放执行锁（重置运行态）** | `busy call / clear busy` 直译，并发编程惯称“重入拒绝”“释放锁”。 |
| **管理运动 / 管理阀 / 管理针筒 / 管理切换** | [device-state-commit.md](<../shared-service/docs/spec/device-state-commit.md#L7-L39>)、[docs/README.md](<../docs/README.md#L71-L86>) | **运维手动运动 / 手动切阀 / 非任务态维护操作** | `admin / managed move` 直译，中文“管理针筒”易被误解为“对针筒进行管理”而非“管理员手动控制”。 |
| **闭合变体 / 闭合契约 / 闭合的 `{...}` / 完整静态表** | [typescript-domain-model.md](<../docs/spec/typescript-domain-model.md#L9>)、[vision-projects.md](<../docs/spec/vision-projects.md#L71>)、[add-driver.md](<../shared-service/docs/spec/add-driver.md#L23>) | **判别联合分支 / 封闭枚举 / 严格对象（禁止额外字段） / 穷尽静态分派表** | TypeScript 生态惯用“判别联合”“严格对象”“穷尽分派表（exhaustive map）”。 |
| **认领 / 封存 / 谱系 / 借入句柄 / 不透明凭据** | [persistence.md](<../shared-service/docs/spec/persistence.md>)、[publication-chain.md](<../shared-service/docs/spec/publication-chain.md>)、[windows-platform.md](<../shared-service/docs/spec/windows-platform.md>) | **接管（一次性消费） / 冻结（只读化） / 版本历史链 / 外部传入句柄 / 封装句柄（Opaque 句柄）** | `claim / seal / lineage / borrowed / opaque` 字面直译，偏离国内后端与系统编程习惯。 |
| **排空应用 / 排空文件会话 / 排空零计数** | [runtime-directory.md](<../shared-service/docs/spec/runtime-directory.md>)、[windows-platform.md](<../shared-service/docs/spec/windows-platform.md>) | **等待后台任务结束 / 等待在途请求完成 / 确认句柄计数归零** | `drain` 过度直译；且本项目本身有“排空清洗液”的流体语义，跨领域混用易割裂语境。 |
| **替身 / 契约替身 / 形状 / 读回 / 不反射 / 脱离进程 / 生成物** | [implementation-plan.md](<../docs/spec/implementation-plan.md#L61-L68>)、[pico-protocol.md](<../docs/spec/pico-protocol.md#L28-L182>)、[engineering-delivery.md](<../docs/spec/engineering-delivery.md#L142>) | **Mock（桩模块） / 数据结构（Schema） / 回读（重新读取） / 不按位反转 / 独立后台进程 / 构建产物（生成文件）** | `test double / shape / read back / reflect / detached process` 的机械直译。 |
| **XLSX 往返 / 编辑往返** | [docs/README.md](<../docs/README.md#L31>)、[lab-data.md](<../docs/spec/lab-data.md#L7>) | **导出-编辑-导入闭环（无损导入导出）** | `round-trip` 在文件编辑语境直译“往返”生硬（机械振荡“往返”则正常）。 |

---

## 四、易产生歧义或偏离工程惯例的表达

| 原词 / 短语 | 典型出现位置 | 建议替换词 | 判断与替换依据 |
|---|---|---|---|
| **固定机器码 / 机器原因字段** | [005-error-code-boundaries.md](<../shared-service/docs/intent/005-error-code-boundaries.md>) | **结构化错误码（机器可读错误码） / 错误原因码字段** | **高危歧义**：中文计算机语境中“机器码”专指 CPU 指令集（machine code），用于指代错误码易产生误解。 |
| **夹具 / 测试夹具 / 参考夹具** | [code-quality.md](<../docs/impl/code-quality.md#L32>)、[at1-engineering.md](<../docs/spec/at1-engineering.md#L112>) | **测试数据 / 测试样例（fixture） / 预设配置** | **领域撞词**：本项目涉及物理自动化实验设备，“夹具”易与硬件机械夹具混淆。 |
| **影子表** | [persistence.md](<../shared-service/docs/spec/persistence.md>)、[complexity-reduction.md](<../shared-service/docs/spec/complexity-reduction.md>) | **暂存状态副本 / 待提交内存副本** | **术语撞词**：数据库领域“影子表”特指压测影子表或在线 DDL 影子表，用于指代进程内临时 Map 副本容易误导。 |
| **“许可”多重混用**（运动许可 / 存量许可 / 发送许可 / 许可流程） | [at1-glossary.md](<../docs/spec/at1-glossary.md#L7>)、[code-quality.md](<../docs/impl/code-quality.md#L24>)、[docs/impl/README.md](<../docs/impl/README.md#L11>) | Lint 放行改为 **存量白名单 / 豁免清单**；发送改为 **发送放行条件**；回零改为 **已验证流程** | 同一个词在四处分别表示 `armed`、Lint 白名单、发包控制、回零校验，严重串义。 |
| **名额 / 并发名额 / 故障名额保留** | [docs/README.md](<../docs/README.md#L65>)、[client-api.md](<../docs/spec/client-api.md#L170>)（全仓 120+ 处） | **并发槽位（slot） / 并发配额（quota） / 故障时保持任务占位** | “名额”偏行政招生口语，后端并发控制通用“槽位/配额/占位”。 |
| **获准 / 披露 / 留存 / 核对案例** | [client-access.md](<../docs/spec/client-access.md#L16>)、[vision-collaboration.md](<../docs/spec/vision-collaboration.md#L98>)、[vision-projects.md](<../docs/spec/vision-projects.md#L44>)、[reconciliation.md](<../docs/spec/reconciliation.md#L11>) | **已授权（允许） / 暴露（返回） / 录制保存配置 / 核对工单（核对单）** | “获准”偏公文、“披露”偏金融、“留存”在互联网语境默认指用户留存率、“案例”指教学范例而非运行时工单。 |
| **微逻辑坐标 / 微逻辑单位** | [002-axis-domain-model.md](<../shared-service/docs/intent/002-axis-domain-model.md>)、[domain-objects-and-contexts.md](<../shared-service/docs/spec/domain-objects-and-contexts.md>) | **定点整数逻辑坐标（10⁻⁶ 逻辑单位）** | 自造单位名，易被误读为物理单位“微米”，实际为放大 10⁶ 倍的定点整数。 |
| **日切 / 未决影响 / 持锁目录** | [persistence.md](<../shared-service/docs/spec/persistence.md>)、[recovery-state.md](<../shared-service/docs/spec/recovery-state.md>)、[m1-contracts.md](<../shared-service/docs/spec/m1-contracts.md>) | **按日滚动（跨日切分） / 未解决的设备影响 / 已加锁的运行目录** | “日切”偏金融清算、“未决”偏法务、“持锁目录”语法上易误读为“目录持有锁”。 |
| **早到 / 提前醒来 / 原位续跑 / 续跑 / 补跑** | [dropwise-dispense-driver.md](<../shared-service/docs/spec/dropwise-dispense-driver.md#L47>)、[service-add.md](<../shared-service/docs/spec/service-add.md#L27>)、[task-lifecycle.md](<../shared-service/docs/spec/task-lifecycle.md>) | **未到期调用 / 定时器提前唤醒 / 断点续跑（原地恢复执行） / 自动重试** | 偏口语化或化学实验用语（“原位”），任务调度领域常用“未到期”“提前唤醒”“恢复执行”。 |
| **本地拒绝 / 本地原因 / 本地检查名** | [error-code-boundaries.md](<../shared-service/docs/spec/error-code-boundaries.md>) | **内部拒绝（进程内拒绝） / 内部原因 / 内部校验项名** | `local` 一律译作“本地”，在本机服务文档中易与网络层的“本机（localhost）”混淆。 |
| **冒充 / 伪装 / 虚构 / 虚报** | [pico-protocol.md](<../docs/spec/pico-protocol.md#L227>)、[at1-control.md](<../docs/spec/at1-control.md#L134>)、[typescript-domain-model.md](<../docs/spec/typescript-domain-model.md#L39>) | **不得视作 / 不得映射为 / 构造虚拟操作 / 误报 / 强制类型断言** | 偏拟人化、道德化表述，技术规范宜使用中性客观的工程动词。 |

---

## 共性根因总结

1. **过度压缩与单字前缀泛化**：高频使用 `私存`、`纯-`、`原-`、`父-`、`零-`、`空-`、`两/三实体`、`单X` 等电报体拼接，丢失了动作主体和语义边界（尤其 `原-` 同时承载 5 种英文原义）。
2. **多义词过载**：`候选`（1300+ 次）、`门禁`（270+ 次）、`许可`、`依据`、`事实` 被当作万能词复用在完全不同的工程层，导致概念界限模糊。
3. **英文直译与领域撞词**：`on the wire → 线上`、`fixture → 夹具`、`machine code → 机器码`、`shadow table → 影子表`、`fresh → 新鲜`、`retire discovery → 发现退役` 属于典型直译，其中前四项在中文开发或本项目硬件场景中存在直接歧义。
