import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const manifestPath = path.join(here, "field-manifest.json");
const service = process.env.AT1_SERVICE_HOME || path.dirname(process.execPath);
const moduleAt = name => import(pathToFileURL(path.join(service, "app/dist/shared-service/src/infrastructure", name + ".js")));

export function businessPorts(devices) {
  return devices.flatMap(row => {
    const port = /\((COM\d+)\)\s*$/i.exec(row.Name)?.[1];
    return port && /^USB\\VID_2E8A&PID_0005&MI_02\\[^\\]+$/i.test(row.DeviceID)
      ? [{ port: port.toUpperCase(), id: row.DeviceID }] : [];
  });
}

function enumerate() {
  const cmd = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); $ErrorActionPreference='Stop'; " +
    "$rows=@(Get-CimInstance Win32_PnPEntity -Filter \"PNPClass='Ports'\" | Where-Object { $_.Present -and $_.ConfigManagerErrorCode -eq 0 } " +
    "| Select-Object Name,DeviceID); ConvertTo-Json -Compress -InputObject $rows";
  const shell = path.join(process.env.SystemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const bytes = execFileSync(shell, ["-NoProfile", "-NonInteractive", "-Command", cmd], { encoding: "utf8", windowsHide: true });
  return businessPorts(JSON.parse(bytes.trim()));
}

async function askPath(ui, label, previous, directory = false, exeName) {
  while (true) {
    const value = (await ui.question(label + " [" + (previous ?? "") + "]：")).trim().replace(/^"(.*)"$/, "$1") || previous;
    if (!value || !path.isAbsolute(value)) { console.log("请输入目标机绝对路径。"); continue; }
    let target = path.normalize(value);
    let info = await stat(target).catch(() => null);
    if (exeName && info?.isDirectory()) {
      target = path.join(target, exeName);
      info = await stat(target).catch(() => null);
    }
    if (directory ? info?.isDirectory() : info?.isFile() && (!exeName || path.basename(target).toLowerCase() === exeName.toLowerCase())) return target;
    console.log("请核对路径并重试：" + target);
  }
}

export async function configure(ui, ports = enumerate) {
  const { canonicalJson } = await moduleAt("persistence/canonical-json");
  const { readFieldBundle } = await moduleAt("runtime/field-manifest");
  await readFieldBundle(manifestPath);
  const before = await readFile(manifestPath, "utf8");
  const m = JSON.parse(before);
  const available = ports();
  if (!available.length) throw new Error("未发现在线 Pico AT1 业务口（MI_02）。请检查 USB 直连和 Pico 固件，再重试。");
  for (const row of available) console.log(row.port + "  " + row.id);
  let board = available.length === 1 ? available[0] : undefined;
  while (!board) {
    const answer = (await ui.question("发现多个 Pico，请输入本装置的 COM 号：")).trim().toUpperCase();
    board = available.find(row => row.port === answer);
  }
  console.log("选用 " + board.port + "。回车沿用显示的路径。");
  const v = m.config.vision;
  const previousExecutable = v.executable;
  v.executable = await askPath(ui, "AITitration.UI.exe 或所在文件夹", v.executable, false, "AITitration.UI.exe");
  v.working_directory = path.dirname(v.executable);
  v.model_directory = await askPath(ui, "模型文件夹", previousExecutable === v.executable && v.model_directory || path.join(v.working_directory, "models"), true);
  m.config.media.camera_ffmpeg_executable = await askPath(ui, "ffmpeg.exe 或 bin 文件夹", m.config.media.camera_ffmpeg_executable, false, "ffmpeg.exe");
  m.config.serial.device_instance_id = m.snapshot.instance_id = board.id;
  const { content_hash: oldHash, ...content } = m.snapshot;
  m.snapshot.content_hash = createHash("sha256").update(canonicalJson(content)).digest("hex");
  const tmp = manifestPath + "." + randomUUID() + ".tmp";
  try {
    await writeFile(tmp, JSON.stringify(m, null, 2) + "\n", { flag: "wx" });
    await readFieldBundle(tmp);
    if (!ports().some(row => row.id === board.id && row.port === board.port)) throw new Error("USB 端口已改变，请重新配置。");
    if (await readFile(manifestPath, "utf8") !== before) throw new Error("清单已由其他操作修改，请重新配置。");
    await rename(tmp, manifestPath);
  } finally { await rm(tmp, { force: true }); }
  console.log("已通过共享服务校验并保存 " + manifestPath);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ui = createInterface({ input: process.stdin, output: process.stdout });
  try { await configure(ui); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
  finally { ui.close(); }
}
