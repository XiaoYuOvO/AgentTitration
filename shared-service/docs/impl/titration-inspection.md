# 滴定首次检查实现

[初始构造与受控上下文](<../../src/application/actions/titration-inspection-context.ts>)按[首次检查规格](<../spec/titration-inspection.md>)复用原TitrationProgress及ValidatedTaskDefinition。ActionIdentity显式携带视觉会话；初值保存本次计划修订和请求纳升，已用、预留及全部窗口和子阶段保持初值。

## 固定资源与当前任务

上下文从当前Running任务复核固定定义、完整初始进度和唯一预算；预算及SYRINGE标定须一致。固定资源由共用fixedTitrationProject复用原analyzeTaskAcceptanceResources，检查精确项目版本、所属模型标签及来源批次浓度，并供[有限段上下文](<titration-segment.md>)复核固定资源。结构或语义失配抛有限InvalidInput；项目内容哈希仍在原受理资源输入边界验证。返回的固定项目与任务、设备均为冻结副本。

## 首次阶段选择

[检查入口](<../../src/application/actions/titration-inspection.ts>)按精确比例检查可信内容。未知液路或设备未决影响锁定暂停；超容量及非空余液来源/批次失配普通暂停。空内容或同来源不足一个完整脉冲进入Source，已有完整脉冲进入Target；成功只增加节点位置并捕获原设备依赖。

候选不提交状态，不扣预算或库存；dose_epoch仍为空，也没有模型加载或机械就绪声明。[原子启动与检查提交](<titration-inspection-commit.md>)负责持久化及重放，实际取排液和视觉协作继续接入。正式服务仍为[8类装配](<service-start.md>)。

## 验证入口

[应用测试](<../../tests/application/titration-inspection.test.ts>)使用[固定资源夹具](<../../tests/fixtures/titration-inspection.ts>)，首轮4个文件共117项通过：滴定检查11项、原滴加检查12项、资源门禁26项及精确数值68项。类型检查、构建及157份契约生成通过；lint为0错误、170条警告，新增检查函数复杂度14，低于硬上限20。

只读审查发现初值预算转换可漏出NumericError，已在转换边界归一为TitrationInspectionError，并在首轮验证前补齐初值及检查入口的非法纳升精度回归。其余主路径未发现确定Required；主Agent核对最终测试并统一验证。
