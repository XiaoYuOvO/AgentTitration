# 滴加来源准备持久化

[准备提交入口](<../../src/application/tasks/dropwise-lifecycle-draft.ts>)按[来源提交规格](<../spec/state-projection-commits.md>)调用原补取准备，保存 Source/lift、所选量及设备和来源库存版本。预算、设备与库存保持原值。

## 具体变体与静态分派

[生命周期契约](<../../../../contracts/src/dropwise-lifecycle-commit.ts>)为各操作保留独立格式，完整集合见[完成提交说明](<dropwise-completion.md#闭合提交与重放>)，原检查提交及记录格式保持。取液准备变体只替换任务，payload 捕获设备和库存身份及预期存储版本、父节点、新传输节点和本次时间；关联清除原生单元、代次、Pico 编号和成员下标。

[Schema 操作表](<../../src/infrastructure/persistence/dropwise-lifecycle-validation.ts>)在装配时创建各操作的具体校验类，提交与记录分别编译，未知操作返回不支持。公共业务联合及生成脚本导出新变体和生命周期联合。

[业务匹配表](<../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.ts>)按固定操作选择具体匹配器。检查沿用原函数，来源准备读取私存当前任务、设备和库存，核对设备及库存存储版本，再从全部私存库存重建候选，逐值比较。来源、份量、预算、节点、传输选量和依赖均受同一次重算约束。

## 发布与恢复

原串行写入器在同步前保留旧任务，同步成功后发布单任务替换。重复同内容提交返回原回执，旧候选排队和同步失败沿用原拒绝与冻结机制。

重放调用同一生命周期匹配表。读取副本即使保持库存版本，也不能通过修改库存基值伪造补取量。正式恢复中断任务，保留已发布的准备量和零预算占用，旧候选及基于恢复后实体的新构造均受运行状态门禁限制。

## 验证入口

[持久化测试](<../../tests/persistence/dropwise-intake-commit.test.ts>)从真实检查提交进入 Source，覆盖空内容与分数余液的零发送发布、完整重放和原回执；同步前可见、旧候选排队和同步失败；合法 Schema 与哈希下的选量、份状态、预算、来源依赖及设备库存版本篡改；同版本库存副本伪造、闭合字段及本地任务模式；准备已发布和未发布两条恢复路径。

关键验证通过：新增持久化 9 项、来源纯准备 10 项、检查应用提交 7 项、检查持久化 9 项、模拟重放 1 项，共 36 项。类型检查、139 份契约生成及 lint 通过；lint 为 0 错误、139 条警告。

[来源定位](<dropwise-source-position.md>)已接入抬针、平移、下针与查询；[连续取液驱动](<dropwise-intake-driver.md>)串联来源阀、泵及抬针，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
