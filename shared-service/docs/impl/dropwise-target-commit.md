# 滴加目标准备提交

[提交入口](<../../src/application/tasks/dropwise-lifecycle-draft.ts>)按[目标提交规格](<../spec/state-projection-commits.md>)将原份内选量候选保存为单任务提交。直接复用可信内容和补取抬针Done两条入口使用同一准备函数，设备和库存保持原值。

## 契约与校验

[滴加生命周期契约](<../../../../contracts/src/dropwise-lifecycle-commit.ts>)为各操作保留独立变体，完整集合见[完成提交说明](<dropwise-completion.md#闭合提交与重放>)。目标准备payload只保存设备身份与预期版本、父节点、新传输节点、操作和时间；库存不参与本次选择或替换。

提交身份绑定当前任务、动作和操作。原生单元、通信代次、Pico编号和成员字段在构造时移除，闭合Schema拒绝调用方额外注入字段。草稿和记录均保持具体操作的类型关联。

[操作校验器](<../../src/infrastructure/persistence/dropwise-lifecycle-validation.ts>)在装配时建立完整静态表，业务草稿和日志Codec分别传入各自的具体Schema。契约生成增加目标提交及记录两份输出，原检查和补取格式保持。

## 重算与同步发布

[生命周期匹配器](<../../src/infrastructure/persistence/business-dropwise-lifecycle-matching.ts>)的 PrepareTargetMatcher 读取当前私存任务及设备，核对设备存储版本，再通过原应用入口重建完整提交。任务CAS和逐值比较同时生效，份量、选量、目标预算、来源依赖或节点变化均不能绕过重算。

同步前查询仍返回原任务和预算。成功后只发布 Target/lift 与本次目标预算预留；针筒内容、设备、液路与来源库存原值保留。准备本身不发送设备命令。

重复提交返回原回执，排队旧候选在前序任务发布后拒绝。同步失败保留此前发布值，并冻结后续普通提交。

## 重放与恢复

原重放处理器复用同一生命周期匹配器，合法哈希仍须通过份内选量重算。外部读取副本即使保持版本不变，也不能通过修改内容产生不同选量。

正式恢复中断任务并保留已发布的目标预算预留及固定份进度。未发布或换新提交UUID的旧准备不能推进；恢复后实体也不能重新构造运行候选。

## 验证入口

[持久化测试](<../../tests/persistence/dropwise-target-commit.test.ts>)以真实Accepted检查直接Target、以及独立模拟Pico完整来源取液和抬针Done作为入口，验证首份只预留2脉冲、零新增发送、设备库存原值、完整重放及原回执。

主要拒绝路径覆盖同步前可见和排队旧候选、同步故障、私存与合法哈希重放拒绝份量/选量/预算/目标/来源依赖和版本篡改、同版本内容副本伪造、闭合变体、本地模式以及恢复后的旧候选。

本功能9项持久化回归通过；第四生命周期分支接入后的联合验证及契约生成结果见[收尾提交说明](<dropwise-batch-commit.md#验证入口与范围>)。

[目标定位](<dropwise-target-position.md>)从已发布目标准备建立查询锚点，依次定位至目标阀阶段；实际排液和抬针后由[收尾提交](<dropwise-batch-commit.md>)发布批次交接。完整串联见[滴加父驱动](<dropwise-driver.md>)，正式装配见[滴加运行会话](<runtime-dropwise-service.md>)。
