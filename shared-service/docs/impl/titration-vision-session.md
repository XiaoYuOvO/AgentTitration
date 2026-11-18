# 滴定视觉会话实现

按[视觉会话规格](<../spec/titration-vision-session.md>)承接Vision/Done，将固定项目交付给独占视觉连接并取得匹配就绪。协调器结果由[可信就绪记录](<vision-ready-observation.md>)专用入口复核并刷盘，任务和设备保持原值，dose_epoch保持null。[首次窗口提交](<vision-window-commit.md>)引用原事实并复核当前绑定后发布可加液上下文。

## 代码入口

- [绑定和就绪契约](<../../../contracts/src/vision-session.ts>)固定服务、任务、设备、动作、会话、连接和项目身份及版本/哈希，严格校验完整回显和相机/模型就绪。
- [机械上下文](<../../src/application/actions/titration-vision-context.ts>)用临时Target/Valve视图复用原受控排液阀校验，对外保留Vision/Done。实际阀输出须等于固定排液输出，交付使用任务固定项目、所需模型、布局、零预算占用和可信针筒内容。
- [视觉端口](<../../src/ports/vision.ts>)隔离活连接发现、启动、项目交付和匹配释放。[会话协调器](<../../src/application/tasks/titration-vision-session.ts>)按单活动任务持有一个绑定，同请求复用原Promise，冲突返回busy，失败保持原状态至显式释放。
- [模拟视觉](<../../src/infrastructure/simulation/simulated-vision-port.ts>)使用注入Clock模拟启动/加载和就绪，保存深冻结交付，支持已有空闲连接、其他绑定占用和断开。释放绑定保留连接。

## 时序与诊断

启动和加载共享接受请求时的单调截止点与一次Clock.sleep。每次下一交付及最终就绪发布前再次检查截止时间，避免定时器回调迟到导致过期成功。异步加载完成后及最终Promise发布前都核对原实体逐值匹配和连接所有权；已Ready的后续检查使用实时实体和绑定，不按原加载期限过期。

超时或取消中止原操作；迟到启动/交付结果经过原AbortSignal和会话身份检查。断开、改绑或实体改变使ready返回null并保留失败，等待显式释放。status暴露loading/ready/failed、完整绑定和闭合错误码，可按服务、任务、动作、会话及binding_id关联诊断。协调器使用ECMAScript私有状态及私有校验方法保持真实构造身份，专用事实写入绕过可覆盖的实例入口；事实记录不直接改变任务暂停或设备状态。connectedBinding只确认已加载且仍独占原连接，允许正常实体推进，由[有限段写入与发送](<titration-segment-commit.md>)在复核本次机械状态后使用，ready继续采用原实体逐值校验。

## 验证入口

[机械上下文测试](<../../tests/application/titration-vision-context.test.ts>)和[会话测试](<../../tests/application/titration-vision-session.test.ts>)使用[视觉夹具](<../../tests/fixtures/titration-vision.ts>)；[发布时序回归](<../../tests/application/titration-vision-race.test.ts>)确定性覆盖最终microtask实体/连接改变、未触发异步超时回调时的迟到启动/加载及最终截止检查。

第二轮4个文件共36项通过：机械上下文5项、会话12项、发布时序6项、原排液阀Worker13项。类型检查、构建和167份契约生成通过；lint为0错误、181条警告，新增prepare复杂度为11，低于硬上限20。独立审查指出的最终发布复核及同步截止检查已修正，并由时序回归验证；两条真实Worker机械入口均成功取得匹配就绪，实体、日志、预算和空窗口保持。

正式服务仍为[8类装配](<service-start.md>)。真实WS认证、C#启动适配、分段加液和滴定服务装配继续接入；M1-G2尚未完成。
