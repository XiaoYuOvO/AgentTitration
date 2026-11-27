import { CliCommandKind } from "./cli-commands.js";
import type { CliOption } from "./cli.js";
import { optionHelp } from "./cli-option-help.js";

const taskControl = "task-id expected-task-version service-instance-id";
const audit = "reason authorization-source service-instance-id";
const projectWrite = `project request-id ${audit}`;
const descriptions = {
  [CliCommandKind.Init]: ["初始化本机运行目录", ""],
  [CliCommandKind.ConfigReload]: ["根据预期配置修订号重新加载配置", "service-instance-id expected-config-revision"],
  [CliCommandKind.ConfigGet]: ["读取服务配置", ""],
  [CliCommandKind.ServiceStatus]: ["查询当前服务实例", ""],
  [CliCommandKind.ServiceRun]: ["启动共享服务；模拟、Pico 诊断、台架和现场模式互斥，默认模拟", ""],
  [CliCommandKind.ServiceLogs]: ["查询持久化运行时间线，支持离线读取、时间范围和关联标识", ""],
  [CliCommandKind.ServiceDiagnostics]: ["查询近期请求拒绝、启动错误及未落盘设备证据", ""],
  [CliCommandKind.ServiceStop]: ["请求关闭当前服务并等待其释放目录", "service-instance-id reason"],
  [CliCommandKind.CredentialRotate]: ["轮换指定用途的凭据", "purpose expected-credential-version service-instance-id"],
  [CliCommandKind.CredentialRevoke]: ["撤销指定用途的凭据", "purpose expected-credential-version service-instance-id"],
  [CliCommandKind.DeviceStatus]: ["查询设备模式、故障和恢复状态", ""],
  [CliCommandKind.DataEdit]: ["导出并编辑工作簿后预览和提交修改", `scope output ${audit}`],
  [CliCommandKind.DataImport]: ["预览或提交实验数据文件，提交时另需 --service-instance-id", "format input reason authorization-source"],
  [CliCommandKind.DataExport]: ["导出指定范围的实验数据", "scope format output service-instance-id"],
  [CliCommandKind.DataCommit]: ["提交实验数据变更", "changes service-instance-id"],
  [CliCommandKind.DataPreview]: ["预览实验数据变更", "changes"],
  [CliCommandKind.DataGet]: ["读取药品、来源、批次、库存或布局", "section"],
  [CliCommandKind.LayoutGet]: ["读取布局，可指定任务", ""],
  [CliCommandKind.ReconciliationGet]: ["查看核对单", ""],
  [CliCommandKind.ReconciliationSubmit]: ["提交指定核对单的现场观察", "observations reconciliation-id request-id service-instance-id"],
  [CliCommandKind.VisionCapabilities]: ["查询视觉能力", ""],
  [CliCommandKind.VisionModelList]: ["列出视觉模型", ""],
  [CliCommandKind.VisionModelGet]: ["查询视觉模型", "model-id"],
  [CliCommandKind.VisionProjectList]: ["列出视觉项目", ""],
  [CliCommandKind.VisionProjectGet]: ["查询指定版本的视觉项目", "project-id version"],
  [CliCommandKind.VisionProjectPreview]: ["预览视觉项目配置", "project"],
  [CliCommandKind.VisionProjectCreate]: ["创建视觉项目", projectWrite],
  [CliCommandKind.VisionProjectVersion]: ["发布视觉项目新版本", `project-id expected-project-version ${projectWrite}`],
  [CliCommandKind.TaskPreview]: ["预览计划结构与用量；运行条件见 task preflight", "plan"],
  [CliCommandKind.TaskPreflight]: ["检查整份计划并按来源列出预算，运行模式须选 --mock 或 --pico-field", "plan revision purpose"],
  [CliCommandKind.TaskSubmit]: ["确认并提交计划，凭任务号跟踪实验终态。默认模拟；指定 --pico-field 使用实机", "plan confirm service-instance-id"],
  [CliCommandKind.TaskStatus]: ["查看任务状态、版本和待办操作", "task-id"],
  [CliCommandKind.TaskLogs]: ["读取指定任务的持久化事件", "task-id"],
  [CliCommandKind.TaskArtifacts]: ["列出任务产物", "task-id"],
  [CliCommandKind.TaskVisionResults]: ["列出任务的视觉结果", "task-id"],
  [CliCommandKind.TaskPause]: ["请求暂停任务", taskControl],
  [CliCommandKind.TaskResume]: ["恢复任务，管理暂停还需暂停号和预期计划修订号", taskControl],
  [CliCommandKind.TaskReviseBudget]: ["提交暂停任务的滴定预算修订", `${taskControl} expected-plan-revision pause-id declared-current-volume-ml additional-budget-ml reason authorization-source`],
  [CliCommandKind.TaskCancel]: ["请求取消任务", taskControl],
  [CliCommandKind.RequestStatus]: ["按用途和原请求号核对业务回执", "purpose request-id"],
} satisfies Record<CliCommandKind, [string, string]>;

const access: Partial<Record<CliCommandKind, string>> = {
  [CliCommandKind.Init]: "本机运行目录的创建和写入权限",
  [CliCommandKind.ServiceRun]: "本机运行目录的读写与独占权限，使用 Pico 时还需访问串口",
  [CliCommandKind.ServiceLogs]: "在线使用 management 凭据，离线需能读取并独占已停服务的运行目录",
  [CliCommandKind.ServiceDiagnostics]: "在线使用 management 凭据，离线需能读取并独占已停服务的运行目录",
  [CliCommandKind.ServiceStop]: "management 凭据，当前无未结束任务及未决设备影响",
  [CliCommandKind.TaskPreflight]: "CLI 使用 management 凭据，只读核对所选 --purpose 的执行权限",
  [CliCommandKind.ReconciliationSubmit]: "management 凭据及对当前核对单的现场观察和明确授权",
};

function commandHelp(command: CliCommandKind, options: readonly CliOption[]) {
  const [summary, required] = descriptions[command];
  const flags: CliOption[] = ["runtime", ...options];
  const requiredKeys = new Set(["runtime", ...required.split(" ")]);
  const example = flags.filter(key => requiredKeys.has(key)).map(key =>
    ["--" + key, optionHelp(command, key)[1]].filter(Boolean).join(" "));
  if (command === CliCommandKind.TaskPreflight) example.push("--mock");
  if (command === CliCommandKind.ServiceLogs) example.push("--pico-id 87");
  return [`agent-titration ${command}　${summary}`, `权限  ${access[command] ?? "当前运行目录的 management 凭据"}`,
    ...flags.map(key => `  --${key}  ${requiredKeys.has(key) ? "必填" : "可选"}　${optionHelp(command, key)[0]}`),
    `示例  agent-titration ${command} ${example.join(" ")}`].join("\n");
}
export function cliHelp(words: readonly string[], options: Readonly<Record<CliCommandKind, readonly CliOption[]>>): string | undefined {
  const prefix = words.join(" ");
  const names = Object.keys(options) as CliCommandKind[];
  const command = names.find(name => name === prefix);
  if (command !== undefined) return commandHelp(command, options[command]);
  const selected = names.filter(name => !prefix || name.startsWith(prefix + " "));
  if (!selected.length) return undefined;
  return ["AgentTitration 管理 CLI", ...selected.map(name => `  ${name.padEnd(27)} ${descriptions[name][0]}`),
    `查看参数与示例  agent-titration ${selected[0]} --help`].join("\n");
}
