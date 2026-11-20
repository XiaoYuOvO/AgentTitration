#!/usr/bin/env node
import { HttpMethod, ClientResultKind } from "./infrastructure/client/http-client.js";
import { setTimeout as delay } from "node:timers/promises";
import { ServiceShutdownPath, ShutdownReasonSchema } from "../../contracts/src/service-shutdown.js";
import { RequestStatus, type RuntimeDirectoryIdentity } from "../../contracts/src/runtime.js";
import { RuntimeAcquireStatus, RuntimeReleaseStatus } from "./ports/platform.js";
export enum CliErrorCode {
  InvalidArguments = "INVALID_ARGUMENTS",
  PlanUnavailable = "PLAN_UNAVAILABLE",
  RequestTooLarge = "REQUEST_TOO_LARGE",
  InvalidPlan = "INVALID_PLAN",
  ProjectUnavailable = "PROJECT_UNAVAILABLE",
  InvalidProject = "INVALID_PROJECT",
  ConfirmationRequired = "CONFIRMATION_REQUIRED",
  UnsupportedMode = "UNSUPPORTED_MODE",
  InstanceMismatch = "INSTANCE_MISMATCH",
  ClientError = "CLIENT_ERROR",
}
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Purpose, Uuid } from "../../contracts/src/common.js";
import { PlanSchema } from "../../contracts/src/plan.js";
import { DeviceListResponseSchema, LayoutResponseSchema, VisionModelResponseSchema, VisionModelListResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema,
  TaskSubmitResponseSchema, TaskLogsResponseSchema } from "../../contracts/src/service-http.js";
import { TaskLogsGetInputSchema } from "../../contracts/src/task-log.js";
import { LayoutGetInputSchema } from "../../contracts/src/layout-query.js";
import { VisionProjectGetInputSchema, VisionProjectInputSchema } from "../../contracts/src/vision-project.js";
import { VisionProjectCreateInputSchema } from "../../contracts/src/vision-project-create.js";
import { VisionModelListInputSchema } from "../../contracts/src/vision-model-query.js";
import { ReconciliationListInputSchema } from "../../contracts/src/reconciliation-query.js";
import { ReconciliationSubmitInputSchema } from "../../contracts/src/reconciliation-submit.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../../contracts/src/service-http.js";
import { createValidator } from "../../contracts/src/validation.js";
import type { ClientResult } from "./infrastructure/client/http-client.js";
import { createLocalServiceClient, LocalServiceClientError } from "./infrastructure/client/local-service-client.js";
import { decodeUtf8Json } from "./infrastructure/client/utf8-json.js";
import { RuntimeInitializationCode } from "../../contracts/src/runtime-initialization.js";
import type { RuntimeInitializationResult } from "../../contracts/src/runtime-initialization.js";
import { RuntimeServiceCode } from "../../contracts/src/runtime-service.js";
import type { RuntimeServiceResult } from "../../contracts/src/runtime-service.js";

import { TaskCommitOperation } from "../../contracts/src/task-commit.js";
import { WaitTaskControlInputSchema } from "../../contracts/src/wait-task-control.js";
import { TitrationBudgetManagementInputSchema } from "../../contracts/src/titration-management.js";
import { TitrationResumeInputSchema } from "../../contracts/src/vision-window-commit.js";
import type { WaitTaskControlOperation } from "../../contracts/src/wait-task-control.js";

const validateUuid = createValidator(Uuid), validatePurpose = createValidator(Purpose), validatePlan = createValidator(PlanSchema);
const validateWaitControl = createValidator(WaitTaskControlInputSchema);
const controlOptions = ["task-id", "service-instance-id", "request-id", "expected-task-version"] as const;
const resumeOptions = ["expected-plan-revision", "pause-id"] as const;
const budgetOptions = ["declared-current-volume-ml", "additional-budget-ml", "reason", "authorization-source"] as const;
const validateTitrationResume = createValidator(TitrationResumeInputSchema);
const validateBudgetRevision = createValidator(TitrationBudgetManagementInputSchema);
export enum CliCommandKind {
  Init = "init",
  ServiceStatus = "service status",
  ServiceRun = "service run",
  ServiceStop = "service stop",
  DeviceStatus = "device status",
  LayoutGet = "layout get",
  ReconciliationGet = "reconciliation get",
  ReconciliationSubmit = "reconciliation submit",
  VisionModelList = "vision model list",
  VisionModelGet = "vision model get",
  VisionProjectGet = "vision project get",
  VisionProjectPreview = "vision project preview",
  VisionProjectCreate = "vision project create",
  TaskPreview = "task preview",
  TaskSubmit = "task submit",
  TaskStatus = "task status",
  TaskLogs = "task logs",
  TaskPause = "task pause",
  TaskResume = "task resume",
  TaskReviseBudget = "task revise-budget",
  TaskCancel = "task cancel",
  RequestStatus = "request status",
}
const commandOptions: Readonly<Record<CliCommandKind, readonly string[]>> = Object.freeze({
  [CliCommandKind.Init]: ["mock"],
  [CliCommandKind.ServiceStatus]: [],
  [CliCommandKind.ServiceRun]: ["mock"],
  [CliCommandKind.ServiceStop]: ["service-instance-id", "request-id", "reason"],
  [CliCommandKind.DeviceStatus]: [],
  [CliCommandKind.LayoutGet]: ["task-id", "limit", "cursor"],
  [CliCommandKind.ReconciliationGet]: ["reconciliation-id", "scope", "limit", "cursor"],
  [CliCommandKind.ReconciliationSubmit]: ["reconciliation-id", "observations", "service-instance-id", "request-id"],
  [CliCommandKind.VisionModelList]: ["limit", "cursor"],
  [CliCommandKind.VisionModelGet]: ["model-id"],
  [CliCommandKind.VisionProjectGet]: ["project-id", "version"],
  [CliCommandKind.VisionProjectPreview]: ["project"],
  [CliCommandKind.VisionProjectCreate]: ["project", "reason", "authorization-source", "service-instance-id", "request-id"],
  [CliCommandKind.TaskPreview]: ["plan"],
  [CliCommandKind.TaskSubmit]: ["plan", "confirm", "service-instance-id", "request-id", "mock"],
  [CliCommandKind.TaskStatus]: ["task-id"],
  [CliCommandKind.TaskLogs]: ["task-id", "limit", "cursor"],
  [CliCommandKind.TaskPause]: controlOptions,
  [CliCommandKind.TaskResume]: [...controlOptions, ...resumeOptions],
  [CliCommandKind.TaskReviseBudget]: [...controlOptions, ...resumeOptions, ...budgetOptions, "resume-after-revision"],
  [CliCommandKind.TaskCancel]: controlOptions,
  [CliCommandKind.RequestStatus]: ["purpose", "request-id"],
});
function parseCommand(input: string): CliCommandKind {
  const command = Object.values(CliCommandKind).find((value) => value === input);
  return command ?? fail(CliErrorCode.InvalidArguments);
}
const valueOptions = new Set(["runtime", "plan", "purpose", "limit", "cursor", "project-id", "version", "project", "model-id", "reconciliation-id", "scope", "observations", ...controlOptions, ...resumeOptions, ...budgetOptions]);
const validateTaskLogs = createValidator(TaskLogsGetInputSchema);
const booleanOptions = new Set(["confirm", "mock", "resume-after-revision"]);
class CliError extends Error {
  constructor(readonly code: CliErrorCode) { super(code); this.name = "CliError"; }
}
function fail(code: CliErrorCode): never { throw new CliError(code); }

function readBooleanOption(argv: readonly string[], index: number, value: string | undefined) {
  const next = argv[index + 1];
  if (value === undefined && (next === "true" || next === "false")) { value = next; index += 1; }
  value ??= "true";
  if (value !== "true" && value !== "false") fail(CliErrorCode.InvalidArguments);
  return { value, index };
}
function readTextOption(argv: readonly string[], index: number, value: string | undefined) {
  return value === undefined ? { value: argv[index + 1], index: index + 1 } : { value, index };
}
function readOption(argv: readonly string[], index: number, argument: string, options: Map<string, string>): number {
  const equals = argument.indexOf("="), name = argument.slice(2, equals < 0 ? undefined : equals);
  if (options.has(name) || (!valueOptions.has(name) && !booleanOptions.has(name))) fail(CliErrorCode.InvalidArguments);
  const inline = equals < 0 ? undefined : argument.slice(equals + 1);
  const entry = booleanOptions.has(name) ? readBooleanOption(argv, index, inline) : readTextOption(argv, index, inline);
  if (!entry.value || entry.value.startsWith("--")) fail(CliErrorCode.InvalidArguments);
  options.set(name, entry.value);
  return entry.index;
}
function scanArguments(argv: readonly string[]) {
  const words: string[] = [], options = new Map<string, string>();
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === undefined) fail(CliErrorCode.InvalidArguments);
    if (!argument.startsWith("--")) words.push(argument);
    else index = readOption(argv, index, argument, options);
  }
  return { words, options };
}
function parse(argv: readonly string[]): { command: CliCommandKind; options: Map<string, string> } {
  const { words, options } = scanArguments(argv), command = parseCommand(words.join(" ")), allowed = commandOptions[command];
  if ([...options.keys()].some(key => key !== "runtime" && !allowed.includes(key))) fail(CliErrorCode.InvalidArguments);
  return { command, options };
}
function required(options: Map<string, string>, name: string): string {
  return options.get(name) ?? fail(CliErrorCode.InvalidArguments);
}
function uuid(input: string): string {
  const checked = validateUuid(input);
  return checked.valid ? checked.value.toLowerCase() : fail(CliErrorCode.InvalidArguments);
}
async function readJsonInput(path: string, unavailable: CliErrorCode, invalid: CliErrorCode): Promise<unknown> {
  let bytes: Buffer;
  try { bytes = await readFile(path); }
  catch { return fail(unavailable); }
  if (bytes.byteLength > 1024 * 1024) fail(CliErrorCode.RequestTooLarge);
  try { return decodeUtf8Json(bytes); }
  catch { return fail(invalid); }
}
async function readPlan(path: string) {
  const input = await readJsonInput(path, CliErrorCode.PlanUnavailable, CliErrorCode.InvalidPlan);
  const checked = validatePlan(input);
  return checked.valid ? checked.value : fail(CliErrorCode.InvalidPlan);
}

type CliContext = Awaited<ReturnType<typeof createLocalServiceClient>>;
const timeout_ms = 30_000;
enum ShutdownReleaseStatus {
  Released = "released",
  TimedOut = "timed_out",
  Unavailable = "unavailable",
}
type CliCommandResult = Readonly<{ value: ClientResult<unknown> | (ClientResult<unknown> & { shutdown_release: ShutdownReleaseStatus })
  | RuntimeInitializationResult | RuntimeServiceResult; exit_code: 0 | 1 }>;
abstract class CliCommand {
  validate(options: Map<string, string>): void {
    if (options.get("mock") === "false") fail(CliErrorCode.UnsupportedMode);
  }
  abstract execute(runtime: string, options: Map<string, string>): Promise<CliCommandResult>;
}
class InitCommand extends CliCommand {
  override async execute(runtime: string): Promise<CliCommandResult> {
    const { initializeRuntime } = await import("./infrastructure/runtime/initialize-runtime.js");
    const attempt = await initializeRuntime(runtime);
    return { value: attempt.result, exit_code: attempt.result.code === RuntimeInitializationCode.Ok ? 0 : 1 };
  }
}
class ServiceRunCommand extends CliCommand {
  override async execute(runtime: string): Promise<CliCommandResult> {
    const control = new AbortController(), stop = () => control.abort();
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    try {
      const { runService } = await import("./infrastructure/runtime/run-read-only-service.js");
      const attempt = await runService(runtime, control.signal);
      return { value: attempt.result, exit_code: attempt.result.code === RuntimeServiceCode.Ok ? 0 : 1 };
    } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
  }
}
abstract class ConnectedCliCommand extends CliCommand {
  override async execute(runtime: string, options: Map<string, string>): Promise<CliCommandResult> {
    const value = await this.request(await createLocalServiceClient(runtime), options);
    return { value, exit_code: value.kind === ClientResultKind.Response && value.status >= 200 && value.status < 300 ? 0 : 1 };
  }
  abstract request(context: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>>;
}
class ServiceStatusCommand extends ConnectedCliCommand {
  override request({ client }: CliContext): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: "/service", response_schema: ServiceResponseSchema, timeout_ms });
  }
}
class ServiceStopCommand extends CliCommand {
  override validate(options: Map<string, string>): void { this.input(options); }

  private input(options: Map<string, string>) {
    const reason = required(options, "reason"), request = options.get("request-id");
    if (!createValidator(ShutdownReasonSchema)(reason).valid) fail(CliErrorCode.InvalidArguments);
    return { reason, instance: uuid(required(options, "service-instance-id")), request_id: request === undefined ? randomUUID() : uuid(request) };
  }

  override async execute(runtime: string, options: Map<string, string>): Promise<CliCommandResult> {
    const input = this.input(options), connected = await createLocalServiceClient(runtime);
    if (input.instance !== connected.service_instance_id) fail(CliErrorCode.InstanceMismatch);
    const value = await connected.client.request({ method: HttpMethod.Post, path: ServiceShutdownPath,
      response_schema: TaskSubmitResponseSchema, timeout_ms, request_id: input.request_id, body: { reason: input.reason } });
    const result = value.kind === ClientResultKind.Response ? value.value.data?.result : null;
    if (!result || typeof result !== "object" || !("status" in result) || result.status !== RequestStatus.Accepted) {
      return { value, exit_code: 1 };
    }
    const shutdown_release = await this.waitForRelease(runtime, connected.runtime_identity);
    return { value: { ...value, shutdown_release }, exit_code: shutdown_release === ShutdownReleaseStatus.Released ? 0 : 1 };
  }

  private async waitForRelease(runtime: string, identity: RuntimeDirectoryIdentity): Promise<ShutdownReleaseStatus> {
    const { WindowsRuntimeOwnership } = await import("./infrastructure/platform/runtime-ownership.js");
    const ownership = new WindowsRuntimeOwnership(), deadline = performance.now() + timeout_ms;
    while (performance.now() < deadline) {
      const acquired = await ownership.acquire(runtime, identity);
      if (acquired.status === RuntimeAcquireStatus.Owned) {
        const released = await ownership.release(acquired.lease);
        return released.status === RuntimeReleaseStatus.Released ? ShutdownReleaseStatus.Released : ShutdownReleaseStatus.Unavailable;
      }
      if (acquired.status !== RuntimeAcquireStatus.Occupied) return ShutdownReleaseStatus.Unavailable;
      await delay(50);
    }
    return ShutdownReleaseStatus.TimedOut;
  }
}
class DeviceStatusCommand extends ConnectedCliCommand {
  override request({ client }: CliContext): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: "/devices", response_schema: DeviceListResponseSchema, timeout_ms });
  }
}
class LayoutGetCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void { super.validate(options); this.input(options); }
  private input(options: Map<string, string>) {
    const task_id = options.get("task-id"), limit = options.get("limit"), cursor = options.get("cursor");
    if (limit !== undefined && !/^[1-9]\d*$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    const checked = createValidator(LayoutGetInputSchema)({
      ...(task_id === undefined ? {} : { task_id: uuid(task_id) }),
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const { task_id, limit, cursor } = this.input(options), query = new URLSearchParams();
    if (task_id !== undefined) query.set("task_id", task_id);
    if (limit !== undefined) query.set("limit", String(limit));
    if (cursor !== undefined) query.set("cursor", cursor);
    return client.request({ method: HttpMethod.Get, path: `/layout${query.size ? `?${query}` : ""}`, response_schema: LayoutResponseSchema, timeout_ms });
  }
}
const validateVisionModelList = createValidator(VisionModelListInputSchema);
class VisionModelListCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void { super.validate(options); this.input(options); }
  private input(options: Map<string, string>) {
    const limit = options.get("limit"), cursor = options.get("cursor");
    if (limit !== undefined && !/^[1-9][0-9]{0,15}$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    const checked = validateVisionModelList({ ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }) });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const { limit, cursor } = this.input(options);
    const params = new URLSearchParams();
    if (limit !== undefined) params.set("limit", String(limit));
    if (cursor !== undefined) params.set("cursor", cursor);
    return client.request({ method: HttpMethod.Get, path: `/vision/models${params.size ? `?${params}` : ""}`,
      response_schema: VisionModelListResponseSchema, timeout_ms });
  }
}
const validateReconciliationList = createValidator(ReconciliationListInputSchema);
class ReconciliationGetCommand extends ConnectedCliCommand {
  private query(options: Map<string, string>) {
    const id = options.get("reconciliation-id"), scope = options.get("scope"), limit = options.get("limit"), cursor = options.get("cursor");
    if (id !== undefined) {
      if (scope !== undefined || limit !== undefined || cursor !== undefined) fail(CliErrorCode.InvalidArguments);
      return { id: uuid(id), params: null };
    }
    if (limit !== undefined && !/^[1-9][0-9]{0,15}$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    const checked = validateReconciliationList({ ...(scope === undefined ? {} : { scope }),
      ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }) });
    if (!checked.valid) fail(CliErrorCode.InvalidArguments);
    const params = new URLSearchParams();
    if (checked.value.scope) params.set("scope", checked.value.scope);
    if (checked.value.limit !== undefined) params.set("limit", String(checked.value.limit));
    if (checked.value.cursor) params.set("cursor", checked.value.cursor);
    return { id: null, params };
  }
  override validate(options: Map<string, string>): void { super.validate(options); this.query(options); }
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const query = this.query(options);
    if (query.id !== null) return client.request({ method: HttpMethod.Get, path: `/reconciliations/${query.id}`,
      response_schema: ReconciliationResponseSchema, timeout_ms });
    return client.request({ method: HttpMethod.Get, path: `/reconciliations${query.params.size ? `?${query.params}` : ""}`,
      response_schema: ReconciliationListResponseSchema, timeout_ms });
  }
}
const validateReconciliationSubmit = createValidator(ReconciliationSubmitInputSchema);
class ReconciliationSubmitCommand extends ConnectedCliCommand {
  override async request({ client, service_instance_id }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    if (uuid(required(options, "service-instance-id")) !== service_instance_id.toLowerCase()) fail(CliErrorCode.InstanceMismatch);
    const request_id = uuid(required(options, "request-id"));
    const raw = await readJsonInput(required(options, "observations"), CliErrorCode.InvalidArguments, CliErrorCode.InvalidArguments);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(CliErrorCode.InvalidArguments);
    const checked = validateReconciliationSubmit({ ...raw, reconciliation_id: uuid(required(options, "reconciliation-id")) });
    if (!checked.valid) fail(CliErrorCode.InvalidArguments);
    const { reconciliation_id, ...body } = checked.value;
    return client.request({ method: HttpMethod.Post, path: `/reconciliations/${reconciliation_id}/observations`, request_id, body,
      response_schema: TaskSubmitResponseSchema, timeout_ms });
  }
}
class VisionModelGetCommand extends ConnectedCliCommand {
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const id = uuid(required(options, "model-id"));
    return client.request({ method: HttpMethod.Get, path: `/vision/models/${id}`, response_schema: VisionModelResponseSchema, timeout_ms });
  }
}
const validateVisionProjectGet = createValidator(VisionProjectGetInputSchema);
class VisionProjectGetCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void { super.validate(options); this.input(options); }
  private input(options: Map<string, string>) {
    const version = required(options, "version");
    if (!/^[1-9][0-9]{0,15}$/u.test(version)) fail(CliErrorCode.InvalidArguments);
    const checked = validateVisionProjectGet({ vision_project_id: uuid(required(options, "project-id")), vision_project_version: Number(version) });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const { vision_project_id, vision_project_version } = this.input(options);
    const path = `/vision/projects/${vision_project_id}/versions/${vision_project_version}`;
    return client.request({ method: HttpMethod.Get, path, response_schema: VisionProjectResponseSchema, timeout_ms });
  }
}
const validateVisionProjectInput = createValidator(VisionProjectInputSchema);
class VisionProjectPreviewCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void { super.validate(options); required(options, "project"); }
  override async request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const raw = await readJsonInput(required(options, "project"), CliErrorCode.ProjectUnavailable, CliErrorCode.InvalidProject);
    const checked = validateVisionProjectInput(raw);
    if (!checked.valid) fail(CliErrorCode.InvalidProject);
    return client.request({ method: HttpMethod.Post, path: "/vision/projects/preview", body: checked.value,
      response_schema: VisionProjectPreviewResponseSchema, timeout_ms });
  }
}
const validateVisionProjectCreate = createValidator(VisionProjectCreateInputSchema);
class VisionProjectCreateCommand extends ConnectedCliCommand {
  override async request({ client, service_instance_id }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    if (uuid(required(options, "service-instance-id")) !== service_instance_id.toLowerCase()) fail(CliErrorCode.InstanceMismatch);
    const request_id = uuid(required(options, "request-id"));
    const project = await readJsonInput(required(options, "project"), CliErrorCode.ProjectUnavailable, CliErrorCode.InvalidProject);
    const checked = validateVisionProjectCreate({ project, reason: required(options, "reason"),
      authorization_source: required(options, "authorization-source") });
    if (!checked.valid) fail(CliErrorCode.InvalidProject);
    return client.request({ method: HttpMethod.Post, path: "/vision/projects", request_id, body: checked.value,
      response_schema: TaskSubmitResponseSchema, timeout_ms });
  }
}
class TaskPreviewCommand extends ConnectedCliCommand {
  override async request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const plan = await readPlan(required(options, "plan"));
    return client.request({ method: HttpMethod.Post, path: "/plans/preview", body: { ...plan }, response_schema: PlanPreviewResponseSchema, timeout_ms });
  }
}
class TaskSubmitCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void {
    if (options.get("confirm") !== "true") fail(CliErrorCode.ConfirmationRequired);
    super.validate(options);
  }
  override async request({ client, service_instance_id }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const expected = uuid(required(options, "service-instance-id"));
    if (expected !== service_instance_id.toLowerCase()) fail(CliErrorCode.InstanceMismatch);
    const request_id = uuid(options.get("request-id") ?? randomUUID());
    const plan = await readPlan(required(options, "plan"));
    return client.request({ method: HttpMethod.Post, path: "/tasks", body: { ...plan, confirm: true, mock: true },
      request_id, response_schema: TaskSubmitResponseSchema, timeout_ms });
  }
}
class TaskStatusCommand extends ConnectedCliCommand {
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: `/tasks/${uuid(required(options, "task-id"))}`,
      response_schema: TaskResponseSchema, timeout_ms });
  }
}
class TaskLogsCommand extends ConnectedCliCommand {
  override validate(options: Map<string, string>): void { super.validate(options); this.input(options); }
  private input(options: Map<string, string>) {
    const limit = options.get("limit");
    if (limit !== undefined && !/^[1-9]\d*$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    const checked = validateTaskLogs({ task_id: uuid(required(options, "task-id")),
      limit: limit === undefined ? undefined : Number(limit), cursor: options.get("cursor") });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const input = this.input(options), query = new URLSearchParams();
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return client.request({ method: HttpMethod.Get, path: `/tasks/${input.task_id}/logs${query.size ? `?${query}` : ""}`,
      response_schema: TaskLogsResponseSchema, timeout_ms });
  }
}
class TaskControlCommand extends ConnectedCliCommand {
  constructor(private readonly operation: WaitTaskControlOperation | "budget-revisions") { super(); }

  protected input(options: Map<string, string>) {
    const version = required(options, "expected-task-version");
    if (!/^[1-9]\d*$/u.test(version)) fail(CliErrorCode.InvalidArguments);
    const checked = validateWaitControl({ task_id: uuid(required(options, "task-id")), expected_task_version: Number(version) });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }

  override validate(options: Map<string, string>): void {
    this.input(options);
    uuid(required(options, "service-instance-id"));
    const request_id = options.get("request-id");
    if (request_id !== undefined) uuid(request_id);
  }

  override request({ client, service_instance_id }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    if (uuid(required(options, "service-instance-id")) !== service_instance_id.toLowerCase()) fail(CliErrorCode.InstanceMismatch);
    const { task_id, ...body } = this.input(options);
    return client.request({ method: HttpMethod.Post, path: `/tasks/${task_id}/${this.operation}`, body,
      request_id: uuid(options.get("request-id") ?? randomUUID()), response_schema: TaskSubmitResponseSchema, timeout_ms });
  }
}
function resumeFields(options: Map<string, string>) {
  const revision = required(options, "expected-plan-revision");
  if (!/^[1-9]\d*$/u.test(revision)) fail(CliErrorCode.InvalidArguments);
  return { expected_plan_revision: Number(revision), pause_id: uuid(required(options, "pause-id")) };
}
class ResumeCommand extends TaskControlCommand {
  constructor() { super(TaskCommitOperation.Resume); }
  override input(options: Map<string, string>) {
    const base = super.input(options);
    if (!options.has("expected-plan-revision") && !options.has("pause-id")) return base;
    const checked = validateTitrationResume({ ...base, ...resumeFields(options) });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
}
class BudgetRevisionCommand extends TaskControlCommand {
  constructor() { super("budget-revisions"); }
  override input(options: Map<string, string>) {
    const checked = validateBudgetRevision({ ...super.input(options), ...resumeFields(options),
      declared_current_volume_ml: Number(required(options, "declared-current-volume-ml")),
      additional_budget_ml: Number(required(options, "additional-budget-ml")),
      reason: required(options, "reason"), authorization_source: required(options, "authorization-source"),
      resume_after_revision: options.get("resume-after-revision") === "true" });
    return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
  }
}
class RequestStatusCommand extends ConnectedCliCommand {
  override request({ client }: CliContext, options: Map<string, string>): Promise<ClientResult<unknown>> {
    const purpose = validatePurpose(required(options, "purpose"));
    if (!purpose.valid) fail(CliErrorCode.InvalidArguments);
    const request_id = uuid(required(options, "request-id"));
    return client.request({ method: HttpMethod.Get, path: `/requests/${purpose.value}/${request_id}`, response_schema: RequestResponseSchema, timeout_ms });
  }
}
const commands: Readonly<Record<CliCommandKind, CliCommand>> = Object.freeze({
  [CliCommandKind.Init]: new InitCommand(),
  [CliCommandKind.ServiceStatus]: new ServiceStatusCommand(),
  [CliCommandKind.ServiceRun]: new ServiceRunCommand(),
  [CliCommandKind.ServiceStop]: new ServiceStopCommand(),
  [CliCommandKind.DeviceStatus]: new DeviceStatusCommand(),
  [CliCommandKind.LayoutGet]: new LayoutGetCommand(),
  [CliCommandKind.ReconciliationGet]: new ReconciliationGetCommand(),
  [CliCommandKind.ReconciliationSubmit]: new ReconciliationSubmitCommand(),
  [CliCommandKind.VisionModelList]: new VisionModelListCommand(),
  [CliCommandKind.VisionModelGet]: new VisionModelGetCommand(),
  [CliCommandKind.VisionProjectGet]: new VisionProjectGetCommand(),
  [CliCommandKind.VisionProjectPreview]: new VisionProjectPreviewCommand(),
  [CliCommandKind.VisionProjectCreate]: new VisionProjectCreateCommand(),
  [CliCommandKind.TaskPreview]: new TaskPreviewCommand(),
  [CliCommandKind.TaskSubmit]: new TaskSubmitCommand(),
  [CliCommandKind.TaskStatus]: new TaskStatusCommand(),
  [CliCommandKind.TaskLogs]: new TaskLogsCommand(),
  [CliCommandKind.TaskPause]: new TaskControlCommand(TaskCommitOperation.Pause),
  [CliCommandKind.TaskResume]: new ResumeCommand(),
  [CliCommandKind.TaskReviseBudget]: new BudgetRevisionCommand(),
  [CliCommandKind.TaskCancel]: new TaskControlCommand(TaskCommitOperation.Cancel),
  [CliCommandKind.RequestStatus]: new RequestStatusCommand(),
});
async function execute(argv: readonly string[]): Promise<CliCommandResult> {
  const { command, options } = parse(argv);
  const runtime = required(options, "runtime"), handler = commands[command];
  handler.validate(options);
  return handler.execute(runtime, options);
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  try {
    const result = await execute(argv);
    console.log(JSON.stringify(result.value));
    return result.exit_code;
  } catch (error) {
    console.log(JSON.stringify({ kind: ClientResultKind.Failure, code: error instanceof LocalServiceClientError || error instanceof CliError ? error.code : CliErrorCode.ClientError }));
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const code = await runCli();
  if (code !== 0) {
    await new Promise<void>(done => { process.stdout.write("", () => done()); });
    process.exit(code);
  }
  process.exitCode = code;
}
