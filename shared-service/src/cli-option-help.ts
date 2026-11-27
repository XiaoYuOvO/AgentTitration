import { ClientPurpose } from "../../contracts/src/common.js";
import { exportSections, LabFileFormat } from "../../contracts/src/lab-data-export.js";
import { LabEditMode } from "../../contracts/src/lab-data-import.js";
import { ReconciliationScope } from "../../contracts/src/reconciliation-query.js";
import type { CliOption } from "./cli.js";
import { CliCommandKind } from "./cli-commands.js";
import { TimelineFormat } from "./cli-timeline.js";

const id = "11111111-1111-4111-8111-111111111111";
const version = "正整数版本号";
const timestamp = "含时区的 ISO 8601 时间";
type OptionHelp = readonly [description: string, example: string];
const options: Record<CliOption, OptionHelp> = {
  runtime: ["本机运行目录路径", ".\\run"],
  "field-manifest": ["实机初始化清单文件，与 --mock 互斥", "field-manifest.json"],
  mock: ["使用模拟模式", ""],
  "pico-field": ["使用现场 Pico 模式", ""],
  "pico-bench": ["使用 Pico 台架模式", ""],
  "pico-diagnostics": ["使用 Pico 诊断模式", ""],
  offline: ["读取已停止服务的目录；默认查询在线服务", ""],
  confirm: ["确认提交，须为 true；单写 --confirm 即为 true", ""],
  "resume-after-revision": ["true|false，预算修订后是否恢复任务，默认 false", ""],
  purpose: [Object.values(ClientPurpose).join("|"), ClientPurpose.Management],
  "service-instance-id": ["服务实例 UUID", id],
  "request-id": ["原请求 UUID。新建写请求可选时，省略由 CLI 生成", id],
  "task-id": ["任务 UUID", id],
  "pause-id": ["本次暂停 UUID", id],
  "reconciliation-id": ["核对单 UUID；查询详情时与列表分页及范围互斥", id],
  "model-id": ["视觉模型 UUID，见 vision model list", id],
  "project-id": ["视觉项目 UUID，见 vision project list", id],
  "device-id": ["设备 UUID", id],
  generation: ["通信代次 UUID", id],
  "pico-id": ["Pico 原命令号，正整数", "87"],
  from: [timestamp + "，起始时间", "2026-11-26T16:30:00+08:00"],
  to: [timestamp + "，结束时间", "2026-11-26T17:30:00+08:00"],
  limit: ["每页条数，正整数，受服务分页配置限制", "50"],
  cursor: ["上一页返回的 next_cursor", "<next_cursor>"],
  section: [exportSections.join("|"), "inventory"],
  scope: [exportSections.join("|") + "，可用逗号分隔多个范围", "inventory"],
  id: ["药品、批次或来源 UUID；layout 只支持分页，单条查询与分页互斥", id],
  format: [Object.values(LabFileFormat).join("|"), LabFileFormat.Json],
  mode: [Object.values(LabEditMode).join("|") + "，默认 preview；commit 需指定服务实例", LabEditMode.Preview],
  output: ["输出文件路径，扩展名与所选格式一致", "lab-data.json"],
  input: ["待导入的本机文件路径", "lab-data.json"],
  plan: ["计划 JSON 文件路径", "plan.json"],
  changes: ["实验数据变更 JSON 文件路径", "changes.json"],
  observations: ["核对单观察声明 JSON 文件路径", "observations.json"],
  project: ["视觉项目配置 JSON 文件路径", "project.json"],
  "authorization-source": ["本次操作的实际授权来源", "现场操作员"],
  reason: ["本次操作原因", "例行维护"],
  "residue-disposition": ["本次暂停的余液处置 JSON，填写实测设备版本、空筒依据与说明", "<JSON>"],
  "declared-current-volume-ml": ["当前实际管内体积，mL，大于等于 0", "1"],
  "additional-budget-ml": ["本次追加滴定预算，mL，大于 0", "0.5"],
  "expected-config-revision": ["当前配置修订号，正整数", "1"],
  "expected-credential-version": ["当前凭据版本，正整数", "1"],
  "expected-plan-revision": ["当前计划修订号，正整数", "1"],
  "expected-project-version": ["当前视觉项目版本，正整数", "1"],
  "expected-task-version": ["当前任务版本，正整数", "1"],
  version: ["视觉项目的" + version, "1"],
  revision: ["待预检草稿的" + version, "1"],
};
const textFormats: OptionHelp = [`${TimelineFormat.Text}|${TimelineFormat.Json}，默认 text`, TimelineFormat.Text];
const overrides: Partial<Record<CliCommandKind, Partial<Record<CliOption, OptionHelp>>>> = {
  [CliCommandKind.TaskPreflight]: { purpose: [[ClientPurpose.Management, ClientPurpose.Mcp].join("|") + "，待核对的提交用途", ClientPurpose.Management], format: textFormats },
  [CliCommandKind.ServiceDiagnostics]: { format: textFormats },
  [CliCommandKind.ServiceLogs]: { format: [Object.values(TimelineFormat).join("|") + "，默认 text", TimelineFormat.Text],
    limit: ["输出条数，1 至 10000，默认 100", "100"] },
  [CliCommandKind.DataEdit]: { output: ["本机 Excel 工作簿路径，使用 .xlsx", "lab-data.xlsx"] },
  [CliCommandKind.ReconciliationGet]: { scope: [Object.values(ReconciliationScope).join("|"), ReconciliationScope.Open] },
};
export function optionHelp(command: CliCommandKind, name: CliOption): OptionHelp {
  return overrides[command]?.[name] ?? options[name];
}
