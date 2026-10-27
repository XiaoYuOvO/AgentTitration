import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Purpose, Uuid } from "../../contracts/src/common.js";
import { PlanSchema } from "../../contracts/src/plan.js";
import { PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema,
  TaskSubmitResponseSchema } from "../../contracts/src/service-http.js";
import { createValidator } from "../../contracts/src/validation.js";
import type { ClientResult } from "./infrastructure/client/http-client.js";
import { createLocalServiceClient, LocalServiceClientError } from "./infrastructure/client/local-service-client.js";

const validateUuid = createValidator(Uuid), validatePurpose = createValidator(Purpose), validatePlan = createValidator(PlanSchema);
const commandOptions: Readonly<Record<string, readonly string[]>> = {
  "service status": [],
  "task preview": ["plan"],
  "task submit": ["plan", "confirm", "service-instance-id", "request-id", "mock"],
  "task status": ["task-id"],
  "request status": ["purpose", "request-id"],
};
const valueOptions = new Set(["runtime", "plan", "service-instance-id", "request-id", "task-id", "purpose"]);
const booleanOptions = new Set(["confirm", "mock"]);
function fail(code: string): never { throw new LocalServiceClientError(code); }

function parse(argv: readonly string[]): { command: string; options: Map<string, string> } {
  const words: string[] = [], options = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) fail("INVALID_ARGUMENTS");
    if (!argument.startsWith("--")) { words.push(argument); continue; }
    const equals = argument.indexOf("="), name = argument.slice(2, equals < 0 ? undefined : equals);
    if (options.has(name) || (!valueOptions.has(name) && !booleanOptions.has(name))) fail("INVALID_ARGUMENTS");
    let value = equals < 0 ? undefined : argument.slice(equals + 1);
    if (booleanOptions.has(name)) {
      const next = argv[index + 1];
      if (value === undefined && (next === "true" || next === "false")) { value = next; index += 1; }
      value ??= "true";
      if (value !== "true" && value !== "false") fail("INVALID_ARGUMENTS");
    } else if (value === undefined) {
      value = argv[++index];
    }
    if (!value || value.startsWith("--")) fail("INVALID_ARGUMENTS");
    options.set(name, value);
  }
  const command = words.join(" "), allowed = commandOptions[command];
  if (!allowed || [...options.keys()].some((key) => key !== "runtime" && !allowed.includes(key))) fail("INVALID_ARGUMENTS");
  return { command, options };
}
function required(options: Map<string, string>, name: string): string {
  return options.get(name) ?? fail("INVALID_ARGUMENTS");
}
function uuid(input: string): string {
  const checked = validateUuid(input);
  return checked.valid ? checked.value.toLowerCase() : fail("INVALID_ARGUMENTS");
}
async function readPlan(path: string) {
  let bytes: Buffer;
  try { bytes = await readFile(path); }
  catch { return fail("PLAN_UNAVAILABLE"); }
  if (bytes.byteLength > 1024 * 1024) fail("REQUEST_TOO_LARGE");
  let input: unknown;
  try { input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { return fail("INVALID_PLAN"); }
  const checked = validatePlan(input);
  return checked.valid ? checked.value : fail("INVALID_PLAN");
}

async function execute(argv: readonly string[]): Promise<ClientResult<unknown>> {
  const { command, options } = parse(argv);
  const runtime = required(options, "runtime");
  if (command === "task submit" && options.get("confirm") !== "true") fail("CONFIRMATION_REQUIRED");
  if (options.get("mock") === "false") fail("UNSUPPORTED_MODE");
  const { client, service_instance_id } = await createLocalServiceClient(runtime);
  const timeout_ms = 30_000;
  switch (command) {
    case "service status": return client.request({ method: "GET", path: "/service", response_schema: ServiceResponseSchema, timeout_ms });
    case "task preview": {
      const plan = await readPlan(required(options, "plan"));
      return client.request({ method: "POST", path: "/plans/preview", body: { ...plan }, response_schema: PlanPreviewResponseSchema, timeout_ms });
    }
    case "task submit": {
      const expected = uuid(required(options, "service-instance-id"));
      if (expected !== service_instance_id.toLowerCase()) fail("INSTANCE_MISMATCH");
      const request_id = uuid(options.get("request-id") ?? randomUUID());
      const plan = await readPlan(required(options, "plan"));
      return client.request({ method: "POST", path: "/tasks", body: { ...plan, confirm: true, mock: true },
        request_id, response_schema: TaskSubmitResponseSchema, timeout_ms });
    }
    case "task status": return client.request({ method: "GET", path: `/tasks/${uuid(required(options, "task-id"))}`,
      response_schema: TaskResponseSchema, timeout_ms });
    case "request status": {
      const purpose = validatePurpose(required(options, "purpose"));
      if (!purpose.valid) fail("INVALID_ARGUMENTS");
      const request_id = uuid(required(options, "request-id"));
      return client.request({ method: "GET", path: `/requests/${purpose.value}/${request_id}`, response_schema: RequestResponseSchema, timeout_ms });
    }
    default: return fail("INVALID_ARGUMENTS");
  }
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  try {
    const result = await execute(argv);
    console.log(JSON.stringify(result));
    return result.kind === "response" && result.status >= 200 && result.status < 300 ? 0 : 1;
  } catch (error) {
    console.log(JSON.stringify({ kind: "failure", code: error instanceof LocalServiceClientError ? error.code : "CLIENT_ERROR" }));
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runCli();
}
