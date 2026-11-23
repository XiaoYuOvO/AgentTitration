import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import koffi from "koffi";
import { LabExportReceiptSchema, LabFileFormat, type LabExportInput } from "../../../../contracts/src/lab-data-export.js";
import { LabEditMode, type LabWorkbookAudit } from "../../../../contracts/src/lab-data-import.js";
import { INITIAL_RUNTIME_PATHS, ServiceConfigSchema } from "../../../../contracts/src/service-config.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { ClientResultKind } from "./http-client.js";
import { exportLabData } from "./lab-export.js";
import { importLabFile } from "./lab-import.js";
import { decodeUtf8Json } from "./utf8-json.js";

enum EditorError { Unavailable = "EDITOR_UNAVAILABLE", Cancelled = "CANCELLED" }
export type WorkbookEditFailure = { kind: ClientResultKind.Failure; code: EditorError; input_path: string; request_id: string };
const validateConfig = createValidator(ServiceConfigSchema), receipt = createValidator(LabExportReceiptSchema);
type Connection = Parameters<typeof importLabFile>[0];
type Edit = LabWorkbookAudit & { input: LabExportInput; output: string; request_id: string };

async function openWorkbook(runtime: string, file: string) {
  const config = validateConfig(decodeUtf8Json(await readFile(join(runtime, INITIAL_RUNTIME_PATHS.config))));
  if (!config.valid) throw new Error("现场配置无效。");
  const { xlsx_executable, xlsx_args } = config.value.editors;
  if (xlsx_executable) {
    const child = spawn(xlsx_executable, [...xlsx_args, file], { shell: false, stdio: "ignore", windowsHide: false });
    await once(child, "spawn");
    child.unref();
    return;
  }
  const library = koffi.load("shell32.dll");
  try {
    const open = library.func("intptr_t __stdcall ShellExecuteW(void *window, str16 operation, str16 file, str16 parameters, str16 directory, int show)");
    if (Number(open(null, "open", file, null, null, 1)) <= 32) throw new Error("系统无法打开工作簿。");
  } finally { library.unload(); }
}

async function waitForSave(file: string) {
  const input = createInterface({ input: process.stdin, terminal: false });
  try {
    process.stderr.write("请保存工作簿后按回车提交：" + file + "\n");
    for await (const line of input) if (line === "") return true;
    return false;
  } finally { input.close(); }
}

export async function editLabWorkbook(connection: Connection, runtime: string, args: Edit) {
  const exported = await exportLabData(connection.client, args.input, args.output, randomUUID());
  if (exported.kind !== ClientResultKind.Response || !("output_path" in exported) || typeof exported.output_path !== "string") return { value: exported, exit_code: 1 as const };
  const input_path = exported.output_path, request_id = args.request_id;
  const fail = (code: EditorError) => ({ value: { kind: ClientResultKind.Failure, code, input_path, request_id } satisfies WorkbookEditFailure, exit_code: 1 as const });
  const registered = receipt(exported.value.data?.result);
  if (!registered.valid) throw new Error("导出回执无效。");
  try { await openWorkbook(runtime, input_path); }
  catch { return fail(EditorError.Unavailable); }
  if (!await waitForSave(input_path)) return fail(EditorError.Cancelled);
  const result = await importLabFile(connection, { input_path, request_id, format: LabFileFormat.Xlsx, mode: LabEditMode.Commit,
    service_instance_id: connection.service_instance_id, reason: args.reason, authorization_source: args.authorization_source }, undefined, registered.value.export_id);
  return { value: { ...result.value, input_path, request_id }, exit_code: result.ok ? 0 as const : 1 as const };
}
