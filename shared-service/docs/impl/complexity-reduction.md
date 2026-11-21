# 存量复杂度治理实现

本实现对应[治理规格](<../spec/command-and-task-lifecycle.md>)。13 个原硬超限函数与新增辅助函数均不超过 10，测量见[代码质量工具](<../../../docs/impl/code-quality.md#存量治理结果>)。原许可表已清空。

## UV

[设备运动前提](<../../src/application/actions/uv-context.ts>)分为设备就绪、UV 资源就绪和运动范围。设备 Schema 已验证布尔物理态，因此 true 同时表达已知且为真。

[输出校验](<../../src/application/actions/validated-uv-decision.ts>)先检查结构和共同身份，再检查暂停、设备单元或完成关系。阶段 Schema 承接 completed 判别。

[预留转换](<../../src/application/tasks/uv-task-reserve.ts>)分开准备任务、验证 inspect 输出和构造实体候选。位置、板位置与停止状态共用未知候选构造。库存可用量由 inspect 精确检查，预留只计算实际保存的预留量。[动作错误映射](<../../src/application/tasks/uv-action-error.ts>)由预留和结算共用。

[执行器](<../../src/application/tasks/uv-task-executor.ts>)按预留、登记、事实和结算推进。提交结果、回执代次及实时门禁在消费恢复点检查。发送前版本与通信复核、订阅和实际 submit 处于同一同步段。保存事实后的门禁检查与纯结算之间也保持同步连续。结算提交恢复后，先复核再构造成功结果。

[UV 回归](<../../tests/application/uv-task-transition.test.ts>)验证第二次设备快照排队改变通信代次时，派发仍紧随本次同步复核。真实文件与模拟 Pico 测试继续验证刷盘发布和同步失败保留预留。

## 持久化与编码

[任务引用](<../../src/infrastructure/persistence/business-task-references.ts>)分别检查信封、当前进度、在途单元、结果和预算。结果允许引用上一动作。预算动作 ID 唯一性保留独立检查。

[提交状态](<../../src/infrastructure/persistence/business-commit-state.ts>)保持去重、结算键、身份、领域关系、版本的失败顺序。prepare 只构造实体影子表和发布闭包。publish 收到真实回执后，建立必含回执的提交记录与结算记录，再同步切换三个索引。

[设备影响关联](<../../src/infrastructure/persistence/business-effect-matching.ts>)分开预留、原预留、证据、终态观测和发送意图。两类事实共用六字段 correlation 比较。预留、发送意图和终态仍按 record_seq 建立因果顺序。

[规范 JSON](<../../src/infrastructure/persistence/canonical-json.ts>)分为标量写出、容器检查和成员递归。属性描述符、Unicode、字节限额和错误先后保持原有行为。祖先集合在容器写完后移除当前对象，允许共享无环引用。

## 文件会话

[后端打开](<../../src/infrastructure/platform/read-session-backend.ts>)按路径、额度、逐段打开、失败清理和成功登记拆分。普通失败复用清理流程，隔离结果继续保留原生现场。

[Worker 接收](<../../src/infrastructure/platform/runtime-read-session.ts>)按消息边界、启动、排空和当前请求拆分。[精确成功回执](<../../src/infrastructure/platform/read-session-receipts.ts>)由静态完整处理器表构造。外部协议继续使用宽 Schema，必需字段和内容关系在接收边界验证。消费方法直接使用已经验证的字段。

成功与普通失败共用完成顺序：清 active、清定时器、减预算、resolve、pump。排空、正常退出和解除原目录凭据的条件保持原样。[消息测试](<../../tests/platform/read-session-message.test.ts>)覆盖错代次、错编号、宽字段、启动失败排空、队列推进及追加不确定性。

## 客户端与快照

[CLI](<../../src/cli.ts>)分开扫描、布尔值消费、文本值消费和命令选项检查。[参数回归](<../../tests/cli/arguments.test.ts>)覆盖等号、显式布尔值、重复与未知选项、缺值和稀疏数组。

[严格 UTF-8 JSON 解码](<../../src/infrastructure/client/utf8-json.ts>)供 CLI、发现、凭据和 HTTP 响应共用。调用方保留自己的错误映射。[发现读取](<../../src/infrastructure/client/discovery.ts>)保留打开、内层 finally 关闭和外层 I/O 错误映射。取消观察点与上限加 1 字节读取保持原样。

[快照资源校验](<../../src/domain/simulation-snapshot-resources.ts>)按资源顺序逐个检查拓扑与范围，再检查零位、容量、清洗和振荡。速度与清洗段继续循环复用，错误数组顺序由现有测试固定。
