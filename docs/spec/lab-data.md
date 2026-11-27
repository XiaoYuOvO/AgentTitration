# 布局、药品数据与来源库存

## 运行格式与数据归属

首版运行时统一使用 JSON 序列化布局与药品数据。序列化端口与领域数据分开，预留其他编码实现入口；首版只提供 JSON 实现。

XLSX 用于明确发起的导入、导出及 CLI 编辑往返，不作为任务运行时的数据源。运行 JSON 由共享服务维护。外部 JSON 修改通过导入或编辑接口校验后生效。

数据分为药品、来源容器、机械布局与来源库存。来源使用独立 x、y 字段，name 表达名称。同名药品可位于不同来源，活跃来源重复占用格位返回错误。首版采用新字段结构，旧中文列工作簿需要显式转换。

机械布局使用独立 JSON 文档，维护来源几何映射、目标管深度与容量、相机和废液位。来源药品数据与机械布局统一校验，任务固定所需快照。

## 稳定身份与状态

药品、来源容器、液体批次与位置分别标识。编辑名称不更换容器身份。更换容器内液体需要明确的新批次，不能仅靠改名称保留旧余液复用依据。

来源格位在任务受理时解析为容器、液体批次与布局版本。针筒余液保存来源与批次依据。位置或液体身份变化时，受影响任务检查固定快照的依赖是否仍成立。

来源库存是实时共享状态，不固定为任务可重复使用的旧余额。任务的标定、动作和布局快照继续固定。

药品浓度使用独立数值和单位，未知时留空。首版保留并校验原单位，不自动换算浓度。

同批补充保留液体身份，换批生成新身份。余液复用检查来源容器与批次，不能仅凭名称相同推断可复用。实体 ID 及 JSON/XLSX 字段采用下文的统一 schema。

## 库存覆盖与量化

库存覆盖药品、水、清洗液和 UV 泵等固定液源。多个泵共用同一实际液源时，共用一份来源库存。

从来源吸出液体时，按确认吸入名义量扣减。独立输液泵按确认输送名义量扣减其入口来源。后续从针筒排向目标或废液时不再次扣来源库存。

取满针筒扣减全部确认吸入量，不只扣实验交付量。来源扣减、目标交付、废液排放与针筒余量分别记账。

库存使用脉冲及固定标定比例计算，名义量与实测量分别表达。人工初始量、补充或盘点保存用户依据。已知余额、预留与未知影响分开。

## 预留与结果

取液发送前预留计划从来源吸出的名义量。并行组需要全部入口来源满足预留条件后才发送。

完整完成后预留转为扣减。受控急刹按确认吸入量扣减，释放未执行部分。能够证明未发送或明确拒绝且无吸液时释放预留。

无法确定吸出量时保留占用，锁定该来源，并建立人工核对项。不得把未知量当作 0 或直接扣原请求量。

库存变化与设备结果、针筒余量和任务进度使用同一[业务提交](<../../shared-service/docs/spec/persistence-and-recovery.md>)。JSON 当前状态由权威记录重建，文件保存不能绕过日志提交。

## 库存不足

滴定初始取液与补取采用以下可取液量：针筒剩余容量、允许行程对应量和来源可用库存三者中的最小值，再按泵比例量化。

补取后针筒的确认可交付量不小于当前段所需量时可以继续，不要求每次都取满。

无法支持当前段且尚未吸液时，任务因库存不足普通暂停。实际补充并更新库存后，用户明确恢复，服务重新检查来源身份、针筒余液、预算与资源条件。

固定清洗或其他不可缩量操作需要足额库存，不能自行减少脉冲后执行。未知吸液结果继续遵守故障核对与原任务不可续跑规则。

模拟运行使用独立库存状态，不扣减真实来源库存。预览只读取并校验，不预留实际库存。

## 共享编辑与权限

DSH 面板、CLI 与 Agent 使用共享服务的同一组数据查询、编辑和导入能力。MCP 与 management 用途可修改，Agent 需取得用户明确授权。服务配置与凭据管理权限保持独立。

编辑先产生类型化变更并校验依赖。一次修改涉及多条记录时，全部通过后统一提交。任一字段错误或冲突均保持原数据，返回可独立判断的错误。

运行期间按影响分类检查：

- 文字说明可保存，当前任务的固定快照保持原值。
- 影响位置、液体身份或库存的修改先暂停依赖任务，并核对在途取液。
- 已有取液预留或未知影响时，先完成撤回、执行或核对处置。
- 生效后重新检查当前任务依赖，不能自动把新布局替换进固定快照。

明确恢复时只继续依赖仍有效的任务。因位置或液体身份改变而无法满足原快照时，需处置原任务并重新提交计划。

## 导入、导出与并发编辑

导出保存格式版本、实体稳定标识和编辑基线。导入按基线、用户编辑值和当前服务值比较，只提交用户修改字段。

未修改字段保留服务最新值。同一字段发生并发修改时返回冲突，不覆盖服务数据。涉及坐标、来源绑定和库存的跨记录约束全部重新校验。

XLSX 与 JSON 采用同一提交规则。没有有效基线的新数据按显式创建或更新请求处理，不能据此整库覆盖已有实时库存。

客户端共用编辑基线和服务端冲突校验，界面组织见[DSH 编辑面板](<../../dsh/docs/spec/lab-data-panel.md>)。

## JSON 文档与字段

所有文档包含 schema_version=1。实体 ID 使用 UUID，version 使用安全正整数。新增记录可由服务分配 ID，更新保留原 ID。配置与导出都校验未知字段。

| 实体 | 字段 |
|---|---|
| drug | drug_id、version、name、cas_number、description |
| batch | batch_id、version、drug_id、concentration、prepared_on、notes |
| source | source_id、version、kind、batch_id、grid、capacity_ml、active |
| inventory | source_id、version、knowledge、remaining、reserved、basis、evidence_ids |
| layout | layout_id、version、coordinate_unit、source_grid、targets、camera_positions、waste_positions、fixed_source_bindings，可选 hole_arrays、rack_grid、hole_center_calibration、fixture_use |

kind 为 grid 或 fixed。grid 来源的 grid 保存非负整数 x、y，batch_id 引用液体批次。fixed 来源由液路绑定定位，grid 为 null，batch_id 可为 null。

source_id 在全部来源中唯一。活跃 grid 来源的格位必须唯一；停用来源保留历史格位。有配置的入口绑定须唯一解析到活跃来源。

capacity_ml 可为 null；非 null 值以 ml 表达，必须大于 0 且能精确转换为整数纳升。库存不得超过容量。库存未知时 remaining 为 null，不能把缺省值当作 0。

浓度为 {value,unit} 或 null。value 为非负有限 JSON 数字。首版单位为 mol/L、mmol/L、mol/mL、g/L、mg/mL、percent_mass、percent_volume、percent_mass_volume。百分比值范围为 0 至 100。日期 prepared_on 使用 YYYY-MM-DD 或 null，CAS、日期和说明可省略为 null。

inventory 的 remaining、reserved 使用[记录规格](<../../shared-service/docs/spec/persistence-and-recovery.md>)中的精确比例。库存查询额外返回只读的 remaining_ml 与 reserved_ml，以十进制字符串显示名义毫升数。服务按最近的整数 nl 舍入，恰好半个 nl 时向上取整，再转换为最多六位小数的 ml 并去掉末尾零。未知余额的 remaining_ml 为 null，零显示为 `"0"`。计算与提交仍使用原始精确比例，人工量输入使用 1 nl 步长。

`coordinate_unit` 声明布局 XY 的单位。取值为 `mm`，初始化、目录和执行快照均使用毫米。`source_grid` 保存 `origin`、`x_vector`、`y_vector`，各项为含 `x`、`y` 数字的严格对象，分别表示 `(0,0)` 的孔心和每行、每列的二维步距。可选 `rack_grid` 保存 `anchor_tube_id`、锚点 `origin` 和每个管号的二维 `hole_vector`，原点和向量沿用同一 XY 点结构。两种阵列的求解见[孔心登记校准](workbench-calibration.md#孔心登记校准)。

`targets` 各项保存 `tube_id`、`x`、`y`、`depth_z`、`capacity_ml` 与 `camera_position_id`。`waste_positions` 各项保存 `waste_id`、`x`、`y` 与 `depth_z`。按阵列定位的目标由服务随布局变更派生 XY，未登记阵列定位时可使用独立的工作位坐标。`camera_positions` 各项保存 `camera_position_id` 与独立滑台的逻辑目标 `position`。`depth_z` 与相机滑台位置使用各自的单位。[坐标单位](numeric-contract.md#来源与轴位置)。实体身份唯一，引用须能解析。

fixed_source_bindings 为严格对象。valve_water、syringe_clean、water_pump、uv_pump 各取活跃来源的 ID 或 null。注射泵清洗水源 `syringe_clean` 使用活跃的固定容器，预览、保存和执行检查同一条件。null 表示入口待配置，依赖该入口的动作须先通过来源检查。同一来源可绑定多个入口，共用同一库存。空目录允许四个入口均为 null。

## 库存修改与液源约束

库存修改使用类型化操作：

| 操作 | 参数与语义 |
|---|---|
| replenish | source_id、expected_inventory_version、volume_ml；明确同批增加量 |
| count | source_id、expected_inventory_version、volume_ml；声明当前绝对量，可为 0 |
| replace_batch | source_id、expected_source_version、expected_inventory_version、new_batch、volume_ml；绑定同组新建批次并建立初始量 |

操作保存 reason、authorization_source 与现场观察依据。修改前无该来源的在途取液和未解决预留，依赖该来源的任务按运行期间编辑规则暂停。库存有未知影响时，普通盘点不能替代[人工核对](<reconciliation.md>)。

原生真实取液也需确定唯一入口液源。无法从位置、阀路和绑定确认来源时拒绝执行。无液体标定使用独立的设备维护流程。行为条件见[设备操作](<at1-control.md#操作允许矩阵>)。

取液量按各自标定比例精确相加。一次操作涉及共用来源的多个成员时，预留全部成员的总吸出量，逐成员确认事实不重复扣减。

归还液体、换液和库存盘点需要明确操作。针筒剩余量不因任务结束自动返还来源库存。

## XLSX 工作表

工作簿固定包含 meta、drugs、batches、sources、inventory、targets、camera_positions、waste_positions、bindings 九张表。首行使用契约字段名，范围外的表只保留表头。meta 采用 key、value 两列，保存 schema_version、export_id、volume_id、directory_file_id 和 scope（JSON 数组文本）。选中布局时另含 layout_id、layout_version、coordinate_unit、source_grid，以及适用的 hole_arrays、rack_grid、hole_center_calibration 和 fixture_use。布局对象以 JSON 文本保存。目录和库存行保留所属实体的 ID 和版本，布局子表共用 meta 中的布局版本。

| 工作表 | 可编辑业务列 |
|---|---|
| drugs | name、cas_number、description |
| batches | drug_id、concentration_value、concentration_unit、prepared_on、notes |
| sources | kind、batch_id、x、y、capacity_ml、active |
| inventory | action、volume_ml、reason；action 为 keep、replenish、count 或 replace_batch |
| targets | tube_id、x、y、depth_z、capacity_ml、camera_position_id |
| camera_positions | camera_position_id、position |
| waste_positions | waste_id、x、y、depth_z |
| bindings | binding_id、source_id |

inventory 以 source_id、version 定位库存，knowledge、remaining_ml、reserved_ml 为只读列。精确量和依据保存在服务端编辑基线。默认 action=keep，用户填写操作时以 reason 提供现场观察。换批在 new_batch 列引用同组新批次，以 expected_source_version 核对来源版本。未改库存时保留编辑期间发生的扣减。日期、UUID 和只读毫升显示值使用文本单元格，坐标、容量和版本使用数值单元格，active 使用布尔单元格。

布局元数据随同一布局版本预览、提交、冲突检查及整组恢复。当前格式的文件以导出原件作基线。文件未编辑的字段保留现场新增值或现场删除结果；编辑同一字段时检查现场是否已变更。已登记阵列中的目标管和已绑定废液孔的 XY 列为派生值。编辑这些行时提交容量、深度及适用的绑定信息，孔位发生变化时由服务随整组布局重算 XY。文件内的孔心证据用于已登记布局的往返，新增现场采集通过[校准接口](../../shared-service/docs/spec/workbench-calibration.md#孔心采集与布局发布)。

新增行的 ID 留空由服务分配。已有行 ID 不能改作另一实体。来源删除采用 active=false，历史及余额保留；缺行本身不删除实体。公式与外部链接返回错误，不求值。

错误定位提供工作表、行、列和规范 JSON 字段路径。单行错误不能导致其他有效行先提交。

## 字段契约查询

管理端与 MCP 以 `GET /v1/lab-data/schema?name=名称` 查询一种资源或库存操作的 JSON Schema。名称为 drugs、batches、sources、inventory、layout、replenish、count 或 replace_batch。响应沿用只读响应信封，data 包含 name 和 schema。每次只返回所选定义，资源定义描述单条记录或布局文档。字段查询仅需相应用途的读取权限，独立于运行数据与任务状态。

药品和批次沿用来源目录的行结构，来源和布局沿用现有公共契约。库存记录关联来源、版本、已知性、精确余额、预留、依据与证据。已知余额可为零，未知余额为 null。库存变更项以 action 区分操作，均携带 source_id、expected_inventory_version、volume_ml 和非空的现场观察说明 observation。补充量须为正数，盘点及新批次初始量可为零。replace_batch 另携带已有来源的 expected_source_version 和同组新建批次的 new_batch。整组修改的 reason、authorization_source 及提交时复核遵守下文规则。字段结构校验后，预览和提交仍须核对纳升精度、容量、任务依赖与实时版本。

## 来源目录查询

管理端与 MCP 可用 `GET /v1/lab-data/{section}` 读取 drugs、batches、sources 三类来源目录记录。省略 id 时按目录文件顺序分页，limit 与 cursor 遵守[公共分页约定](<client-api.md>)。指定 id 时按该分区的 UUID 匹配，大小写等价，返回包含该条记录的页；缺失返回 404。详情参数与分页参数互斥。响应 data 包含 section、items 和 next_cursor，空分区返回空数组。游标绑定实例、凭据用途及版本、分区和已发布目录内容，失配时返回 400。

管理 CLI 入口为 `data get --section drugs|batches|sources`，可带 `--id` 或 `--limit`、`--cursor`。MCP 使用 `query_lab_data` 的同名分区及参数。读取内容来自初始化目录和权威日志共同生成的当前视图，包括停用来源和固定液源。当前任务固定的布局仍由布局查询入口提供。

## 来源库存查询

`GET /v1/lab-data/inventory` 按来源 UUID 查询现场库存。参数、响应页结构、用途和错误与来源目录查询相同，分页按库存视图的记录顺序。游标绑定当前现场库存视图的内容。管理 CLI 使用 `data get --section inventory`，MCP 使用 `query_lab_data` 的 inventory 分区。

现场库存查询、导出、计划准入与执行读取同一来源库存实体的版本、已知性、余额、预留量、依据和证据。初始化文件仅提供来源身份与未知余额基线。已登记的初始观察、后续登记余量、换批、预留、实际扣减和人工核对按权威日志顺序发布。新增来源和它的版本 1 未知库存同批生效。同组登记余量时生效库存为版本 2。模拟执行使用独立库存。裸 Pico 验收可在专用模拟目录将登记布局与模拟执行布局配置为同一身份，登记和结算均作用于该模拟库存。

## 现场布局查询

`GET /v1/lab-data/layout` 返回现场布局及其来源，按来源、目标管、相机位和废液位的顺序分页。每页包含布局身份、版本、几何参数、固定液源绑定及当前清洗策略使用的去重废液位编号列表 `required_waste_ids`，`limit` 限制这四类条目的合计数量。响应复用[布局页](<client-api.md#http-路由>)，task_id 为 null。游标绑定服务实例、凭据用途及版本、现场布局与来源目录内容。该入口只接受 limit 与 cursor，服务从已经交叉校验的当前现场布局和来源视图取数。

管理 CLI 使用 `data get --section layout`，MCP 使用 `query_lab_data` 的 layout 分区。实验执行布局由 `GET /v1/layout` 提供，模拟模式下读取模拟配置或任务固定快照。两类查询的游标各自在原入口续读。

## 现场数据编辑预览

`POST /v1/lab-data/changes/preview` 接收 changes、reason 和 authorization_source。changes 至少一项，条数上限使用运行配置的 import_records。目录行由 section（drugs、batches 或 sources）、id、expected_version 和 value 组成。value 包含该分区全部业务字段，身份和版本由服务填写。创建使用客户端选定的 UUID 和 expected_version=0，更新使用查询所得版本。UUID 大小写等价。

来源的 value 包含 kind、batch_id、grid、capacity_ml 和 active。新增来源同时取得版本 1 的未知库存，余额为 null，预留量为零。编辑已有来源保留库存身份；变更已有来源内的液体批次使用 replace_batch。来源容量按整数纳升核对，不能低于已知库存；有在途预留的来源须完成处置后才能变更。

服务按整组最终状态检查活跃格位唯一性、批次引用和固定入口绑定。可以在一组内交换两个来源的格位，也可以同时新增来源、改绑入口并停用原来源。停用来源保留原格位、库存及历史。关联液面及固定入口在同次提交解除，引用未解除则拒绝停用。来源查询、现场布局页及库存页在同一提交边界发布各自的变化。

现场盘点和同批补充使用 section=inventory，同行填写操作字段 action、source_id、expected_inventory_version、volume_ml 和 observation。盘点按绝对量建立已知库存，同批补充在已知余额上精确相加。余额仍有未知影响或预留时返回 409。新增来源可在同一组内按初始库存版本 1 盘点。服务按整组生效后的容量校验库存，操作顺序不影响结果。

现场换批使用 section=inventory 和 action=replace_batch。服务同时核对已有来源与库存的预期版本，按 volume_ml 建立新批初始余额，并将该来源绑定到同组创建的 new_batch。新批次行与换批行可按任意顺序填写。预留、未知影响、容量和数量精度沿用盘点规则。

同组还可编辑该来源的位置、容量或启用状态。显式来源行填写原批次或本次新批次，两行的预期来源版本都须匹配当前来源。生效后的来源只增加一个版本。若输入省略来源行，服务在候选结果末尾按换批输入顺序追加相应来源行。新批次、来源、库存与本次观察一同发布和恢复。

库存候选行给出下一版本、operator_declared 依据、指向本次现场观察的证据 ID，以及操作、数量和观察说明。每次独立提交的盘点都是新的观察，即使余额相同也更新版本。预览分配的证据 ID 仅供预览；提交回执中的 ID 用于查询与恢复。同一请求重试沿用原回执。

机械布局使用 section=layout、id、expected_layout_version 和 value。id 指向当前现场布局，预期版本为正整数，value 包含布局全部业务字段。服务保留布局身份和 schema_version。目标管、相机和废液位的身份在各自集合内唯一；目标引用有效相机，清洗策略引用有效废液位，有配置的固定液源绑定引用活跃来源。UUID 按大小写等价匹配。相同业务内容保留原版本，成功候选与其他分区一样以 expected_version 返回原版本。

服务按同一份现场目录计算整组结果。每个身份在所属分区内只能出现一次。先确定整组修改后的药品身份，再校验批次引用；同组新建药品与批次的输入顺序可以互换。成功响应按输入顺序返回 changes，每项给出 section、id、expected_version 与候选 record。新记录版本为 1，实际更改的记录版本加 1，业务字段相同的记录保留当前版本。预览只计算候选记录。版本不符返回 409 及冲突位置，无效引用或重复目标返回 422 及出错位置，整组均不生效。

管理 CLI 使用 `data preview --changes <JSON文件>`，文件包含完整预览请求。MCP 的 `edit_lab_data` 默认使用 preview 模式，也可显式传入 mode=preview。两种入口与 HTTP 服务共用同一校验。模拟任务使用独立数据快照，现场药品与批次预览不改动任务固定版本。

## 现场数据编辑提交

`POST /v1/lab-data/changes` 使用与预览相同的 changes、reason 和 authorization_source，另带 service_instance_id 与 request_id。MCP 的 `edit_lab_data` 使用 mode=commit 并核对调用方提供的实例；管理 CLI 使用 `data commit --changes <JSON文件> --service-instance-id <UUID>`，可带 --request-id。两种用途分别按实例内请求去重规则处理重试。版本冲突返回 409，引用错误返回 422。

服务在串行提交期间重新计算整组候选记录，核对凭据、存储状态及当前版本。全部通过后，服务将本组实际变化作为一次权威提交保存，整组刷盘成功后一起发布并返回各项最终版本。大批量提交的日志格式与中断恢复见[现场目录提交](../../shared-service/docs/spec/persistence-and-recovery.md#现场目录提交)。目录与布局的业务字段相同时保留原版本。库存盘点、补充和换批随同组目录修改发布，库存页的游标绑定生效后的库存内容。查询与后续预览读取最新发布的目录；既有模拟任务继续使用受理时的快照。重启和历史清理后的恢复须保留已提交药品、批次、来源与现场布局的内容、版本及顺序。现场布局可以与目录行在一次请求中提交，任一项冲突整组拒绝。现场布局内容变化后，先前的现场布局游标失效。模拟执行布局继续使用独立快照。

## JSON 导出与基线

管理端与 MCP 使用 `POST /v1/lab-data/exports` 提交 service_instance_id、request_id、format=json 和 scope。scope 是非空的分区数组，成员取 drugs、batches、sources、inventory、layout，每项最多一次。服务规范化分区顺序，同一用途和请求 ID 重试返回原导出回执。创建和下载均需现场数据编辑权限。

服务从同一个已发布视图读取所选分区。JSON 文件保存 schema_version=1、export_id、data_identity、scope 和 data。data_identity 由运行目录的 volume_id 和 directory_file_id 组成。data 只包含所选分区，目录和库存为按当前顺序排列的完整记录数组，layout 为完整布局。库存保留精确余额、预留、版本与依据。记录上限沿用 import_records，布局按目标管、相机位、废液位、固定绑定和一条几何记录计数。文件大小受 import_bytes 限制。

服务保存导出时的原始 JSON 文件作为编辑基线。权威日志登记 export_id、运行目录身份、范围、格式、字节数与 SHA-256。登记刷盘后，创建回执返回该元数据。准备文件失败或登记明确被拒绝时，服务回收本次独占创建的导出文件及基线。删除限于导出目录中 UUID 命名的 JSON 和 XLSX，并复核路径、单一硬链接、长度和 SHA-256。复核或删除失败时返回存储错误。登记结果不确定时保留文件供恢复核对。持有回执的客户端使用 `GET /v1/lab-data/exports/{export_id}` 下载文件。服务按登记核对文件长度和摘要，客户端下载的字节与登记一致。导入通过 export_id 重新取得受校验的原始值。业务数据随后发生变化时，同一次导出的文件内容保持固定。

管理 CLI 使用 `data export --format json --scope drugs,batches --output <文件> --service-instance-id <UUID>`，可带 --request-id。scope 用逗号分隔所需分区。MCP 的 `export_lab_data` 使用分区数组和 output_path。调用方先核对服务实例，再登记导出，下载前重新核对实例和目录身份。两个入口共用下载与保存逻辑。

客户端按回执长度接收原始字节，核对 SHA-256 后在目标目录发布完整文件。首次保存使用调用方指定的新文件名。目标已存在且长度和摘要相同，可复用该文件。目标内容不同时返回本地文件冲突。成功返回实际路径和创建回执；下载或保存失败时返回错误和已取得的回执，可使用原 request_id 再次保存到选定位置。

## XLSX 导出与基线

管理 CLI 和 MCP 在导出入口使用 format=xlsx 和所需分区。服务从同一已发布视图生成[九张工作表](#xlsx-工作表)及规范 JSON 基线。导出回执的 byte_length 与 sha256 对应 XLSX 文件，baseline 的同名字段对应单独保存的 JSON 原件。下载接口按登记格式返回文件名和媒体类型。客户端沿用回执校验和同名文件冲突规则，重试可取回同一文件。

## JSON 导入预览

`POST /v1/lab-data/imports/preview` 接收 format=json、reason、authorization_source，以及编辑后的 document 或显式 changes。document 沿用导出文件结构，服务按 export_id 读取登记原件，核对目录身份、格式版本及分区集合。缺少有效基线时，可单独提交带预期版本的显式 changes。新增目录行和库存操作可使用[现场编辑格式](#现场数据编辑预览)写入 changes。与 document 一起提交的显式操作须位于导出范围内。

已有目录行按身份对应原件。文件中的身份和版本用于定位编辑基线。服务逐字段比较原件、文件值和当前记录，只把实际编辑字段叠加到当前记录，并采用当前实体版本生成候选。相同字段在服务端和文件中均已变化时，整组返回 409，指出文件字段路径。缺行保留服务端记录。修改库存查询列返回 422，盘点、补充与换批通过显式操作表达。

布局中的目标管、相机位与废液位分别按稳定身份匹配。文件可添加位置或修改位置字段，行顺序和缺行均保留服务端已有行。固定入口绑定及网格坐标按字段合并。服务将合并结果与显式操作一起复用现场编辑检查。成功预览返回 paths 和 changes，分别列出实际编辑字段的 JSON 路径和候选记录；原样导入返回两个空数组。预览使用 import_bytes 限制请求字节数，使用 import_records 限制文件行与显式操作的合计数。

## JSON 导入提交

`POST /v1/lab-data/imports` 在预览输入上增加 service_instance_id 与 request_id。management 或 MCP 可提交。服务以登记原件计算文件编辑内容，按稳定身份归并文件目录行，保留显式操作的顺序、原因和授权来源。服务核对身份、实例和请求字节上限后，以服务实例、用途、请求 ID 及规范业务内容识别重试。JSON 与 XLSX 均在首次受理和执行时按当前 import_records 复核业务变更。已登记请求在记录上限调低后仍返回原回执，复用请求 ID 改写规范业务内容返回 409。

服务在提交时重新读取当前目录，依照预览规则比较字段，并复核库存、布局、版本及权限。字段冲突的错误包括文件路径，整组保持原状态。全部通过后按[现场目录提交](../../shared-service/docs/spec/persistence-and-recovery.md#现场目录提交)保存变化。成功回执包含 export_id（无基线时为 null）和 changed_count，按实际发布的实体行计数。原样导入登记成功回执，changed_count 为零。

## XLSX 导入预览与提交

XLSX 与 JSON 共用导入预览和提交路由。工作簿请求使用媒体类型 `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`，正文为 XLSX 原始字节。X-AT-Import 头使用 UTF-8 JSON 的 Base64URL 编码传入 reason、authorization_source。提交还需 service_instance_id、request_id。服务按 import_bytes 接收文件，按[解压上限](../../shared-service/docs/spec/runtime-and-discovery.md#资源默认值)检查工作簿。

服务按表名和首行列名读取九张固定表，允许调整数据行及列的顺序。空行跳过。文本、数值和布尔按字段类型读取；prepared_on 接受 ISO 日期文本或电子表格的日期单元格。单元格错误、公式、外部链接及重复表头均使整组无效。可定位的错误返回 sheet、row、column 和 path，行号从 1 开始，column 使用电子表格列标。预览返回与 JSON 相同的候选记录和字段路径。

有 export_id 时，服务核对登记的格式、目录身份和范围，按登记 JSON 基线还原文件的业务字段。已有目录行保留导出版本。库存的只读列按原件核对，keep 保留现场余额，其他操作按[库存修改契约](#库存修改与液源约束)转换。布局按稳定位置身份和绑定名合并。已有行缺失时保留现场记录。空 ID 的新药品、批次及来源在规范化时分配稳定 ID，同一基线和相同新增内容在预览、提交、重试中得到同一 ID。新行也可以显式给出 ID 和初始预期版本 0，以便同组其他行引用。

无 export_id 的工作簿以目录行明确表达创建和更新，更新需提供 ID 及当前预期版本。布局与库存依赖已登记的基线或带预期版本的显式操作。服务将工作簿转为与 JSON 共用的业务变更，提交前重新检查现场状态。错误发生时整组保持原状态。相同请求的去重依据是规范业务内容，另存或重新压缩工作簿后可沿用请求 ID。

## 管理端与 MCP 导入文件

管理 CLI 使用 `data import --input <文件> --format <json|xlsx> --reason <原因> --authorization-source <授权来源>`。MCP 使用 import_lab_data，参数为 input_path、format、reason、authorization_source。默认模式为预览。提交时指定 mode=commit（CLI 为 `--mode commit`）及 service_instance_id，可提供 request_id。两端返回同一份候选变更、字段路径或提交回执。XLSX 字段错误同时返回可定位的工作表、行和列。

客户端先从已认证实例的 `GET /v1/lab-data/imports/limits` 取得当前生效的 import_bytes，再按上限读取本地文件和发送请求。JSON 输入可以是编辑后的导出文档，也可以是包含 document 或 changes 的对象。客户端校验 JSON，按调用参数补入授权与提交标识。XLSX 按[工作簿导入契约](#xlsx-导入预览与提交)发送原始字节和独立元数据头，由服务解析一次。两种格式均在发送前核对实例及运行目录，预览按普通消息上限与 import_bytes 的较大值接收。输入文件始终保留。

## 管理 CLI 工作簿编辑

管理用途执行 `data edit --scope <分区列表> --output <文件.xlsx> --service-instance-id <UUID> --reason <原因> --authorization-source <授权来源>`。可用 --request-id 指定最终导入的请求标识。CLI 先核对实例，再用独立请求导出所选分区，校验文件摘要并保存到指定路径。已有的不同内容按导出文件冲突处理。

CLI 通过[本机编辑器设置](../../shared-service/docs/spec/runtime-and-discovery.md#配置分组)打开工作簿，在标准错误输出文件路径和保存提示。用户保存后在终端按回车，CLI 从同一文件读取修改并向原实例提交。收到输入结束或中断时退出，保留文件。导出、启动编辑器和提交错误均可区分，提交结果给出文件路径及请求标识，可沿用该标识重试导入。标准输出只返回最终 JSON 结果。

交互编辑提交在 X-AT-Import 中附带 expected_export_id，绑定本次导出的基线。服务在登记请求前核对工作簿的 export_id，再按常规导入规则处理并发修改。换成另一个工作簿或清除基线时，整组修改保持原状。

## 数据查询与写入接口

| 路由 | 行为 |
|---|---|
| GET /v1/lab-data/schema | 按资源或操作读取首版字段 schema |
| GET /v1/lab-data/{section} | 查询 drugs、batches、sources、inventory、layout、roi_calibrations 或 measurements，支持有界分页 |
| POST /v1/lab-data/changes/preview | 校验类型化修改与影响，返回错误或可提交变更 |
| POST /v1/lab-data/changes | 明确提交通过检查的修改 |
| POST /v1/lab-data/imports/preview | 解析 JSON/XLSX 并返回编辑差异、冲突与运行影响 |
| POST /v1/lab-data/imports | 校验并原子提交 JSON 或 XLSX 导入差异 |
| POST /v1/lab-data/exports | 生成包含编辑基线的 JSON 或 XLSX 导出 |

预览不更改领域数据。写入包含公共请求字段、changes、reason、authorization_source，以及受影响实体的预期版本。布局修改另需 expected_layout_version。有依赖任务时需对应 expected_task_version。

服务不自动暂停后保存。预览返回需要暂停的任务；调用方先明确暂停、处理在途取液，再提交基于当前版本的修改。确认状态变化后保持原授权范围，不能自动覆盖冲突字段重试。

导出基线包含 export_id、被编辑字段值与版本，并关联本运行目录的数据身份。导出记录先保存到权威日志，导入时核对原基线、范围和引用。原基线记录已清理时，先重新预览差异，不按未经验证的文件基线覆盖当前数据。

无基线导入通过当前预览建立新提交依据，只允许明确的创建和更新。

XLSX 经有界文件上传传输，JSON 使用结构化请求。请求去重比较规范化变更，不以 ZIP 压缩字节判断业务是否相同。文件大小、行数与输出上限见[服务配置](<../../shared-service/docs/spec/runtime-and-discovery.md>)。

## 测量记录与固定 ROI 标定

图像定量结果作为两段新数据保存，与药品、来源、库存共用同一套检查点与版本规则。

| 段 | 字段 |
|---|---|
| `roi_calibrations` | `roi_calibration_id`、`version`、`camera_id`、`camera_position_id`、`width`、`height`、`rois[{tube_id,x0,x1,y0,y1}]`、`white_roi`、`source`、`created_by`、`annotated_image_path`、`created_at`、`evidence_id` |
| `measurements` | `measurement_id`、`version`、`method`、`camera_id`、`roi_calibration_id`、`roi_calibration_version`、`anchor`、`feature`、`points[{tube_id,mass_ug,signal,residual_ug,mask_ratio}]`、`curve{slope,intercept,r2,rmse_ug,points_used}`、`sample{tube_id,signal,concentration_ug_ml,sample_volume_ml}`、`quality_warning`、`artifact_path`、`image_sha256`、`created_at` |

约束：

- ROI 标定的分辨率与相机位必须与该相机当前状态一致，否则分析拒绝执行。
- 测量记录只新增、不修改；重新分析产生新记录并引用原标定版本。
- 标定与记录均随运行目录的数据身份绑定，导入导出按[实验数据往返](#导入、导出与并发编辑)规则处理。
- 两者都只由已登记相机与已受理请求产生，不接受直接文件编辑。

查询与写入见[标准曲线分析](standard-curve-analysis.md)。

## 持久化与恢复

服务提供当前有效的 JSON 数据视图。未解决库存影响、针筒来源和当前任务保留关联。日志恢复、数据保留及重新核对见[持久化规格](<../../shared-service/docs/spec/persistence-and-recovery.md>)。

## 验收

- JSON 为唯一运行数据编码，XLSX 只作显式往返。
- 同名不同位置、稳定实体与批次身份均可区分。
- 库存按确认吸出量扣减，满针筒、共用来源和未知结果正确记账。
- 不足库存普通暂停，明确补充后才允许恢复。
- 导入未改字段保留最新值，重叠修改和无效引用整次拒绝。
- CLI 回车后自动导入，错误保留编辑文件。
- 面板、CLI 与 Agent 返回相同业务结果与版本冲突。
- 模拟不改变真实库存，原生取液不绕过来源检查。

## 工作台孔位

`hole_arrays.platform` 保存 X 行数、Y 列数、两方向圆心距和孔半径，`hole_arrays.rack` 保存单排孔数、圆心距和半径。长度使用 mm，相邻孔圆心距至少等于孔径。各夹具可保存 `tolerances`，其中 `pitch_mm` 和 `center_mm` 为允许的最大孔距误差、独立孔心误差，二维矩形阵列还使用 `angle_deg` 表示最大夹角误差。长度公差非负，夹角公差在 0° 至 90° 之间，含 0°。现场数值待实测，旧布局缺少字段时可加载修复。载物台右上为 `(0,0)`，试管架右端为 0 号。现场通过[孔心登记校准](workbench-calibration.md#孔心登记校准)取得执行坐标。`hole_center_calibration` 按载物台与试管架保存已采用的采集点、定位依据摘要和校验结果，随求解出的阵列及派生工作位一起发布。普通编辑及文件导入只可往返已保存的采集依据。登记或替换依据通过已受理的孔心采集请求办理。

`fixture_use` 保存按格位登记的液面、对应 `source_id`、唯一废液孔及按 `tube_id` 登记的试管备注。活跃试剂来源按格位绑定孔心，液面只对该来源和格位生效，品名从该批次的药品目录取得。废液孔与活跃试剂来源互斥。移动废液标记或更新载物台定位时，按新网格更新清洗引用的废液位 XY。试管按管号关联容量、出液深度和固定相机参考，发布试管架定位时同步更新已登记试管的 XY。

编码 Agent 独立迁移继续使用的现场工作位，按原布局和原轴比例计算已绑定来源格位、试管与废液位的整数目标脉冲，再按设备生效的毫米标定转换并逐点核对。差异或缺少依据的工作位列为待核对，独立试管保留等价坐标。切换前结清原目录未决项。已完成实验保留原件。
