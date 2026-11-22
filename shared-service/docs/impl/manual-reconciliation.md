# 人工核对的查询、登记与结案

核对单把已提交的任务、设备、库存和原始设备事实关联起来。服务用它登记现场声明，判断哪些影响仍待处理，并在结案时发布供后续任务使用的状态。对外字段与权限见[人工核对契约](<../../../docs/spec/reconciliation.md>)，模拟设备可接受的证据见[设备状态投影规格](<../spec/state-projection-commits.md>)。

## 核对单和分页

业务提交发布后，`ReconciliationCaseLedger.remember` 收集受影响实体。首次出现影响时以提交事件 ID 建立核对单；设备、关联任务或库存的版本变化时递增核对单版本。同一设备上新增的影响归入当前未结核对单。读取详情时，服务按历史操作、来源库存、受影响的设备资源、针筒内容和目标管的顺序构造核对项，再对照已登记声明和设备事实计算剩余项。受影响的操作缺少资源清单时，要求系统停止依据。[核对单实现](<../../src/infrastructure/persistence/reconciliation-case-ledger.ts>)

列表默认返回未结核对单。分页游标绑定服务实例、调用用途、凭据版本、筛选范围、结果数及最后一项的标识和版本。调用方可凭核对单 ID 取得详情，提交时应使用本次读取的核对单版本、设备状态版本及关联暂停任务版本。[列表与详情查询](<../../src/application/service-reconciliation-query.ts>)

## 登记现场声明

`ServiceReconciliationSubmission` 接收 MCP 或管理端请求。受理队列串行安排检查与写入，在执行前复核权限、存储状态和版本。领域检查按核对项匹配来源批次、资源、目标管或原操作 ID。每项声明都带说明；停机声明还需引用当前有效的停止事件。分步登记成功后，服务把本次声明及其日志事件 ID 加入核对单，返回新版本和剩余项。[提交入口](<../../src/application/service-reconciliation-submit.ts>) · [声明匹配](<../../src/domain/reconciliation-submission.ts>)

刷新系统状态时，服务先检查当前核对单是否已有有效的双板停止依据，再经模拟设备会话提交 `STATE SYSTEM`。登记设备事实后重新读取核对单，只在取得新的有效系统状态事件时返回成功。停止依据核对服务实例、通信纪元、受影响操作和关联终态。[状态采集](<../../src/infrastructure/runtime/runtime-simulated-device.ts>) · [停止依据](<../../src/infrastructure/persistence/reconciliation-stop-evidence.ts>)

## 结案与历史执行量

结案在写入队列中依据当前状态生成修改。等待任务中断、库存核对和未知滴定段各有结案条件。库存声明绑定来源和批次，确认的新余量与原占用一起更新。未知滴定段须具备当前停机与系统状态依据，并完成所需现场声明。服务在同一提交中发布设备和任务结果，清除相关预留，把原操作关联到核对单。原段的未知执行量仍可从原日志查询。[库存结算](<../../src/infrastructure/persistence/reconciliation-stock.ts>) · [滴定段结案](<../../src/infrastructure/persistence/reconciliation-dose.ts>)

写入获得耐用回执后，服务重新读取核对单，返回状态和剩余项。已解决的核对单触发应用层结案通知；版本冲突返回前置条件失败，写入结果未知时保留请求的未知状态。客户端可用请求 ID 查询结果。[提交回执处理](<../../src/application/service-reconciliation-submit.ts>)
