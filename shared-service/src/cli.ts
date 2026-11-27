#!/usr/bin/env node
import { HttpMethod, ClientResultKind } from "./infrastructure/client/http-client.js";
import { cliHelp } from "./cli-help.js";
import { cliBusinessExit, receiptFollowup } from "./cli-exit.js";
import { formatPreflight } from "./cli-preflight.js";
import { PlanPreflightInputSchema, type PlanPreflightInput } from "../../contracts/src/plan-preflight.js";
import { PlanPreflightResponseSchema } from "../../contracts/src/service-http.js";
import { serviceTimeline } from "./cli-timeline.js";
import { serviceDiagnostics } from "./cli-diagnostics.js";
import { DeviceMode } from "../../contracts/src/simulation.js";
import { setTimeout as delay } from "node:timers/promises";
import { CredentialOperation, type CredentialUpdate } from "../../contracts/src/credential-update.js";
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
import { extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Purpose, Uuid } from "../../contracts/src/common.js";
import { PlanSchema } from "../../contracts/src/plan.js";
import { VisionCapabilitiesResponseSchema, VisionProjectListResponseSchema, DeviceListResponseSchema, LayoutResponseSchema, VisionModelResponseSchema, VisionModelListResponseSchema, VisionProjectResponseSchema, VisionProjectPreviewResponseSchema, PlanPreviewResponseSchema, RequestResponseSchema, ServiceResponseSchema, TaskResponseSchema,
  ApiWriteResponseSchema, TaskLogsResponseSchema, VisionResultsResponseSchema, VisionArtifactListResponseSchema } from "../../contracts/src/service-http.js";
import { TaskLogsGetInputSchema } from "../../contracts/src/task-log.js";
import { LabDataSchemaName } from "../../contracts/src/lab-data.js";
import { LabFileFormat, LabExportInputSchema, type LabExportInput } from "../../contracts/src/lab-data-export.js";
import { LabWorkbookAuditSchema, type LabWorkbookAudit, LabImportFileSchema, type LabImportFile } from "../../contracts/src/lab-data-import.js";
import { importLabFile, type LocalImportFailure } from "./infrastructure/client/lab-import.js";
import { editLabWorkbook, type WorkbookEditFailure } from "./infrastructure/client/lab-editor.js";
import { exportLabData } from "./infrastructure/client/lab-export.js";
import { LabChangesInputSchema } from "../../contracts/src/lab-data-changes.js";
import { LabChangesPreviewResponseSchema } from "../../contracts/src/service-http.js";
import { LabDataReadSchema, catalogQueryPath, type LabDataRead } from "../../contracts/src/lab-catalog-query.js";
import { ConfigResponseSchema, CatalogResponseSchema } from "../../contracts/src/service-http.js";
import { LayoutGetInputSchema, PageInputSchema } from "../../contracts/src/layout-query.js";
import { VisionProjectGetInputSchema, VisionProjectInputSchema } from "../../contracts/src/vision-project.js";
import { VisionProjectCreateInputSchema } from "../../contracts/src/vision-project-create.js";
import { visionListPath } from "../../contracts/src/vision-project-query.js";
import { ReconciliationListInputSchema } from "../../contracts/src/reconciliation-query.js";
import { ReconciliationSubmitInputSchema } from "../../contracts/src/reconciliation-submit.js";
import { ReconciliationListResponseSchema, ReconciliationResponseSchema } from "../../contracts/src/service-http.js";
import { createValidator } from "../../contracts/src/validation.js";
import type { ValidationResult } from "../../contracts/src/validation.js";
import type { Static } from "@sinclair/typebox";
import type { ClientResult } from "./infrastructure/client/http-client.js";
import { createLocalServiceClient, LocalServiceClientError } from "./infrastructure/client/local-service-client.js";
import { decodeUtf8Json } from "./infrastructure/client/utf8-json.js";
import { RuntimeInitializationCode } from "../../contracts/src/runtime-initialization.js";
import type { RuntimeInitializationResult } from "../../contracts/src/runtime-initialization.js";
import { RuntimeServiceCode } from "../../contracts/src/runtime-service.js";
import type { RuntimeServiceResult } from "../../contracts/src/runtime-service.js";

import { TaskCommitOperation } from "../../contracts/src/task-commit.js";
import { TaskControlInputSchema } from "../../contracts/src/task-control.js";
import { TitrationBudgetManagementInputSchema } from "../../contracts/src/titration-management.js";
import { ManagementResumeInputSchema } from "../../contracts/src/titration-management.js";
import type { TaskControlInput, TaskControlOperation } from "../../contracts/src/task-control.js";
import type { TitrationBudgetManagementInput, ManagementResumeInput } from "../../contracts/src/titration-management.js";

const validateUuid = createValidator(Uuid), validatePurpose = createValidator(Purpose), validatePlan = createValidator(PlanSchema);
const validateShutdownReason = createValidator(ShutdownReasonSchema);
const validateLayoutGet = createValidator(LayoutGetInputSchema);
const validateWaitControl = createValidator(TaskControlInputSchema);
const controlOptions = ["task-id", "service-instance-id", "request-id", "expected-task-version"] as const;
const resumeOptions = ["expected-plan-revision", "pause-id"] as const;
const budgetOptions = ["declared-current-volume-ml", "additional-budget-ml", "reason", "authorization-source"] as const;
const validateManagementResume = createValidator(ManagementResumeInputSchema);
const validateBudgetRevision = createValidator(TitrationBudgetManagementInputSchema);
export { CliCommandKind } from "./cli-commands.js";
import { CliCommandKind } from "./cli-commands.js";
const credentialOptions = ["purpose", "expected-credential-version", "service-instance-id", "request-id"] as const;
const commandOptions = Object.freeze({
  [CliCommandKind.Init]: ["mock", "field-manifest"],
  [CliCommandKind.ConfigReload]: ["service-instance-id", "expected-config-revision", "request-id"],
  [CliCommandKind.ConfigGet]: [],
  [CliCommandKind.ServiceStatus]: [],
  [CliCommandKind.ServiceRun]: ["mock", "pico-diagnostics", "pico-bench", "pico-field"],
  [CliCommandKind.ServiceLogs]: ["offline", "format", "from", "to", "service-instance-id", "generation", "request-id", "task-id", "device-id", "pico-id", "limit"],
  [CliCommandKind.ServiceDiagnostics]: ["offline", "format"],
  [CliCommandKind.CredentialRotate]: credentialOptions,
  [CliCommandKind.CredentialRevoke]: credentialOptions,
  [CliCommandKind.ServiceStop]: ["service-instance-id", "request-id", "reason"],
  [CliCommandKind.DeviceStatus]: [],
  [CliCommandKind.DataEdit]: ["scope", "output", "service-instance-id", "request-id", "reason", "authorization-source"],
  [CliCommandKind.DataImport]: ["format", "input", "mode", "reason", "authorization-source", "request-id", "service-instance-id"],
  [CliCommandKind.DataExport]: ["format", "scope", "output", "service-instance-id", "request-id"],
  [CliCommandKind.DataCommit]: ["changes", "service-instance-id", "request-id"],
  [CliCommandKind.DataPreview]: ["changes"],
  [CliCommandKind.DataGet]: ["section", "id", "limit", "cursor"],
  [CliCommandKind.LayoutGet]: ["task-id", "limit", "cursor"],
  [CliCommandKind.ReconciliationGet]: ["reconciliation-id", "scope", "limit", "cursor"],
  [CliCommandKind.ReconciliationSubmit]: ["reconciliation-id", "observations", "service-instance-id", "request-id"],
  [CliCommandKind.VisionCapabilities]: [],
  [CliCommandKind.VisionModelList]: ["limit", "cursor"],
  [CliCommandKind.VisionModelGet]: ["model-id"],
  [CliCommandKind.VisionProjectList]: ["limit", "cursor"],
  [CliCommandKind.VisionProjectGet]: ["project-id", "version"],
  [CliCommandKind.VisionProjectPreview]: ["project"],
  [CliCommandKind.VisionProjectVersion]: ["project-id", "expected-project-version", "project", "reason", "authorization-source", "service-instance-id", "request-id"],
  [CliCommandKind.VisionProjectCreate]: ["project", "reason", "authorization-source", "service-instance-id", "request-id"],
  [CliCommandKind.TaskPreview]: ["plan"],
  [CliCommandKind.TaskPreflight]: ["plan", "revision", "purpose", "mock", "pico-field", "format"],
  [CliCommandKind.TaskSubmit]: ["plan", "confirm", "service-instance-id", "request-id", "mock", "pico-field"],
  [CliCommandKind.TaskStatus]: ["task-id"],
  [CliCommandKind.TaskArtifacts]: ["task-id", "limit", "cursor"],
  [CliCommandKind.TaskVisionResults]: ["task-id", "limit", "cursor"],
  [CliCommandKind.TaskLogs]: ["task-id", "limit", "cursor"],
  [CliCommandKind.TaskPause]: controlOptions,
  [CliCommandKind.TaskResume]: [...controlOptions, ...resumeOptions, "residue-disposition"],
  [CliCommandKind.TaskReviseBudget]: [...controlOptions, ...resumeOptions, ...budgetOptions, "resume-after-revision"],
  [CliCommandKind.TaskCancel]: controlOptions,
  [CliCommandKind.RequestStatus]: ["purpose", "request-id"],
} as const satisfies Record<CliCommandKind, readonly string[]>);
export type CliOption = "runtime" | (typeof commandOptions)[CliCommandKind][number];
function parseCommand(input: string): CliCommandKind {
  const command = Object.values(CliCommandKind).find((value) => value === input);
  return command ?? fail(CliErrorCode.InvalidArguments);
}
const knownOptions = new Set<string>(["runtime", ...Object.values(commandOptions).flat()]);
const validateTaskLogs = createValidator(TaskLogsGetInputSchema);
const booleanOptions = new Set(["confirm", "mock", "pico-diagnostics", "pico-bench", "pico-field", "resume-after-revision", "offline"]);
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
  if (options.has(name) || !knownOptions.has(name)) fail(CliErrorCode.InvalidArguments);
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
  const { words, options } = scanArguments(argv), command = parseCommand(words.join(" ")), allowed: readonly string[] = commandOptions[command];
  if ([...options.keys()].some(key => key !== "runtime" && !allowed.includes(key))) fail(CliErrorCode.InvalidArguments);
  return { command, options };
}
function requiredValue(value: string | undefined): string {
  return value ?? fail(CliErrorCode.InvalidArguments);
}
function required(options: ReadonlyMap<string, string>, name: string): string {
  return requiredValue(options.get(name));
}
function validInput<T>(checked: ValidationResult<T>): T {
  return checked.valid ? checked.value : fail(CliErrorCode.InvalidArguments);
}
function uuid(input: string): string {
  return validInput(validateUuid(input)).toLowerCase();
}
function requestId(provided: string | undefined): string {
  return provided === undefined ? randomUUID() : uuid(provided);
}
function requireMockMode(options: ReadonlyMap<string, string>): void {
  if (options.get("mock") === "false") fail(CliErrorCode.UnsupportedMode);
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
type CliCommandResult = Readonly<{ value: WorkbookEditFailure | LocalImportFailure | ClientResult<unknown> | (ClientResult<unknown> & { shutdown_release: ShutdownReleaseStatus })
  | RuntimeInitializationResult | RuntimeServiceResult | string; exit_code: 0 | 1; stderr?: string }>;
abstract class CliCommand<TInput> {
  async run(runtime: string, options: ReadonlyMap<string, string>): Promise<CliCommandResult> {
    return this.execute(runtime, this.parseInput(options));
  }
  protected abstract parseInput(options: ReadonlyMap<string, string>): TInput;
  protected abstract execute(runtime: string, input: TInput): Promise<CliCommandResult>;
}
class InitCommand extends CliCommand<string | undefined> {
  override parseInput(options: ReadonlyMap<string, string>) {
    const path = options.get("field-manifest");
    if (!path) requireMockMode(options);
    else if (options.has("mock")) fail(CliErrorCode.InvalidArguments);
    return path;
  }
  override async execute(runtime: string, path: string | undefined): Promise<CliCommandResult> {
    const { initializeRuntime } = await import("./infrastructure/runtime/initialize-runtime.js");
    const attempt = await initializeRuntime(runtime, undefined, path);
    return { value: attempt.result, exit_code: attempt.result.code === RuntimeInitializationCode.Ok ? 0 : 1 };
  }
}
function exceptionStack(error: unknown, seen = new Set<Error>()): string {
  if (!(error instanceof Error)) return String(error);
  if (seen.has(error)) return error.message;
  seen.add(error);
  const stack = error.stack ?? error.message;
  const causes: readonly unknown[] = error instanceof AggregateError ? error.errors : error.cause === undefined ? [] : [error.cause];
  return [stack, ...causes.map(cause => `Caused by ${exceptionStack(cause, seen)}`)].join("\n");
}
class ServiceRunCommand extends CliCommand<DeviceMode> {
  protected override parseInput(options: ReadonlyMap<string, string>): DeviceMode {
    if (options.get("pico-field") === "true") {
      if (options.has("mock") || options.has("pico-diagnostics") || options.has("pico-bench")) fail(CliErrorCode.InvalidArguments);
      return DeviceMode.PicoField;
    }
    if (options.get("pico-bench") === "true") {
      if (options.has("mock") || options.has("pico-diagnostics")) fail(CliErrorCode.InvalidArguments);
      return DeviceMode.PicoBench;
    }
    if (options.get("pico-diagnostics") === "true") {
      if (options.has("mock")) fail(CliErrorCode.InvalidArguments);
      return DeviceMode.PicoDiagnostic;
    }
    requireMockMode(options);
    return DeviceMode.Simulated;
  }
  override async execute(runtime: string, mode: DeviceMode): Promise<CliCommandResult> {
    const control = new AbortController(), stop = () => control.abort();
    process.on("SIGINT", stop); process.on("SIGTERM", stop);
    try {
      const { serviceRunners } = await import("./infrastructure/runtime/run-read-only-service.js");
      const attempt = await serviceRunners[mode](runtime, control.signal);
      const { startup_error, cleanup_errors = [] } = attempt.diagnostic;
      const errors = cleanup_errors.map(error => `资源清理失败\n${exceptionStack(error)}`);
      if (startup_error !== undefined) errors.unshift(exceptionStack(startup_error));
      return { value: attempt.result, exit_code: attempt.result.code === RuntimeServiceCode.Ok ? 0 : 1,
        ...(errors.length > 0 ? { stderr: errors.join("\n") } : {}) };
    } catch (error) {
      console.error(exceptionStack(error));
      throw error;
    } finally { process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop); }
  }
}
abstract class ConnectedCliCommand<TInput> extends CliCommand<TInput> {
  override async execute(runtime: string, input: TInput): Promise<CliCommandResult> {
    const value = await this.request(await createLocalServiceClient(runtime), input);
    return { value, exit_code: value.kind === ClientResultKind.Response && value.status >= 200 && value.status < 300 ? 0 : 1 };
  }
  protected abstract request(context: CliContext, input: TInput): Promise<ClientResult<unknown>>;
}
class TimelineCommand extends CliCommand<ReadonlyMap<string, string>> {
  constructor(private readonly query: typeof serviceTimeline) { super(); }
  override parseInput(options: ReadonlyMap<string, string>) { return options; }
  override async execute(runtime: string, options: ReadonlyMap<string, string>): Promise<CliCommandResult> {
    try { return { value: await this.query(runtime, options), exit_code: 0 }; }
    catch (error) { return { value: JSON.stringify({ kind: ClientResultKind.Failure, code: CliErrorCode.ClientError,
      message: error instanceof Error ? error.message : String(error) }), exit_code: 1 }; }
  }
}
abstract class UnparameterizedCommand extends ConnectedCliCommand<void> {
  protected override parseInput(): void {}
}
class ConfigGetCommand extends UnparameterizedCommand {
  override request({ client }: CliContext): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: "/config", response_schema: ConfigResponseSchema, timeout_ms });
  }
}
class ServiceStatusCommand extends UnparameterizedCommand {
  override request({ client }: CliContext): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: "/service", response_schema: ServiceResponseSchema, timeout_ms });
  }
}
function positiveVersion(text: string): number {
  const version = Number(text);
  if (!/^[1-9][0-9]{0,15}$/u.test(text) || !Number.isSafeInteger(version)) fail(CliErrorCode.InvalidArguments);
  return version;
}
type CredentialCliInput = Omit<CredentialUpdate, "operation"> & { instance: string; request_id: string };
class CredentialCommand extends CliCommand<CredentialCliInput> {
  constructor(private readonly operation: CredentialOperation) { super(); }
  protected override parseInput(options: ReadonlyMap<string, string>): CredentialCliInput {
    return { purpose: validInput(validatePurpose(required(options, "purpose"))),
      expected_credential_version: positiveVersion(required(options, "expected-credential-version")),
      instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }
  override async execute(runtime: string, input: CredentialCliInput): Promise<CliCommandResult> {
    return submitManagementUpdate(runtime, input, `/credentials/${input.purpose}/${this.operation}`, { expected_credential_version: input.expected_credential_version });
  }
}
type ManagementWrite = Readonly<{ instance: string; request_id: string }>;
async function submitManagementUpdate(runtime: string, input: ManagementWrite, path: string, body: Record<string, number>): Promise<CliCommandResult> {
  const { client, service_instance_id } = await createLocalServiceClient(runtime);
  if (input.instance !== service_instance_id) fail(CliErrorCode.InstanceMismatch);
  const value = await client.request({ method: HttpMethod.Post, path, request_id: input.request_id, body, response_schema: ApiWriteResponseSchema, timeout_ms });
  return { value, exit_code: value.kind === ClientResultKind.Response && value.value.data?.status === RequestStatus.Succeeded ? 0 : 1 };
}
type ReloadInput = ManagementWrite & { expected_config_revision: number };
class ConfigReloadCommand extends CliCommand<ReloadInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): ReloadInput {
    return { instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")),
      expected_config_revision: positiveVersion(required(options, "expected-config-revision")) };
  }
  override execute(runtime: string, input: ReloadInput) {
    return submitManagementUpdate(runtime, input, "/config/reload", { expected_config_revision: input.expected_config_revision });
  }
}
type ServiceStopInput = Readonly<{ reason: Static<typeof ShutdownReasonSchema>; instance: string; request_id: string }>;
class ServiceStopCommand extends CliCommand<ServiceStopInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): ServiceStopInput {
    const reason = validInput(validateShutdownReason(required(options, "reason")));
    return { reason, instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }

  override async execute(runtime: string, input: ServiceStopInput): Promise<CliCommandResult> {
    const connected = await createLocalServiceClient(runtime);
    if (input.instance !== connected.service_instance_id) fail(CliErrorCode.InstanceMismatch);
    const value = await connected.client.request({ method: HttpMethod.Post, path: ServiceShutdownPath,
      response_schema: ApiWriteResponseSchema, timeout_ms, request_id: input.request_id, body: { reason: input.reason } });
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
class DeviceStatusCommand extends UnparameterizedCommand {
  override request({ client }: CliContext): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: "/devices", response_schema: DeviceListResponseSchema, timeout_ms });
  }
}
const validateLabChanges = createValidator(LabChangesInputSchema);
async function readLabChanges(path: string) {
  const raw = await readJsonInput(path, CliErrorCode.InvalidArguments, CliErrorCode.InvalidArguments);
  return validInput(validateLabChanges(raw));
}
const validateImportFile = createValidator(LabImportFileSchema);
class LabDataImportCommand extends CliCommand<LabImportFile> {
  protected override parseInput(options: ReadonlyMap<string, string>): LabImportFile {
    const input = Object.fromEntries([...options].filter(([key]) => key !== "runtime").map(([key, value]) =>
      [key === "input" ? "input_path" : key.replaceAll("-", "_"), value]));
    return validInput(validateImportFile(input));
  }
  override async execute(runtime: string, args: LabImportFile): Promise<CliCommandResult> {
    const result = await importLabFile(await createLocalServiceClient(runtime), args);
    return { value: result.value, exit_code: result.ok ? 0 : 1 };
  }
}
type ExportInput = { input: LabExportInput; output: string; instance: string; request_id: string };
const validateExport = createValidator(LabExportInputSchema);
const validateWorkbookAudit = createValidator(LabWorkbookAuditSchema);
class LabDataEditCommand extends CliCommand<ExportInput & LabWorkbookAudit> {
  protected override parseInput(options: ReadonlyMap<string, string>) {
    const output = resolve(required(options, "output"));
    if (extname(output).toLowerCase() !== ".xlsx") return fail(CliErrorCode.InvalidArguments);
    const audit = validInput(validateWorkbookAudit({ reason: required(options, "reason"), authorization_source: required(options, "authorization-source") }));
    const input = validInput(validateExport({ format: LabFileFormat.Xlsx, scope: required(options, "scope").split(",") }));
    return { ...audit, input, output, instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }
  override async execute(runtime: string, args: ExportInput & LabWorkbookAudit): Promise<CliCommandResult> {
    const connection = await createLocalServiceClient(runtime);
    requireInstance(args.instance, connection.service_instance_id);
    return editLabWorkbook(connection, runtime, args);
  }
}
class LabDataExportCommand extends CliCommand<ExportInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): ExportInput {
    const input = validInput(validateExport({ format: required(options, "format"), scope: required(options, "scope").split(",") }));
    return { input, output: required(options, "output"), instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }
  override async execute(runtime: string, args: ExportInput): Promise<CliCommandResult> {
    const { client, service_instance_id } = await createLocalServiceClient(runtime);
    requireInstance(args.instance, service_instance_id);
    const value = await exportLabData(client, args.input, args.output, args.request_id);
    return { value, exit_code: "output_path" in value ? 0 : 1 };
  }
}

class LabDataCommitCommand extends ConnectedCliCommand<{ path: string; instance: string; request_id: string }> {
  protected override parseInput(options: ReadonlyMap<string, string>) {
    return { path: required(options, "changes"), instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }
  override async request({ client, service_instance_id }: CliContext, input: { path: string; instance: string; request_id: string }): Promise<ClientResult<unknown>> {
    requireInstance(input.instance, service_instance_id);
    return client.request({ method: HttpMethod.Post, path: "/lab-data/changes", body: await readLabChanges(input.path),
      request_id: input.request_id, response_schema: ApiWriteResponseSchema, timeout_ms });
  }
}
class LabDataPreviewCommand extends ConnectedCliCommand<string> {
  protected override parseInput(options: ReadonlyMap<string, string>): string { return required(options, "changes"); }
  override async request({ client }: CliContext, path: string): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Post, path: "/lab-data/changes/preview", body: await readLabChanges(path),
      response_schema: LabChangesPreviewResponseSchema, timeout_ms });
  }
}
const validateLabDataRead = createValidator(LabDataReadSchema);
const labDataResponses = {
  [LabDataSchemaName.Drugs]: CatalogResponseSchema, [LabDataSchemaName.Batches]: CatalogResponseSchema,
  [LabDataSchemaName.Sources]: CatalogResponseSchema, [LabDataSchemaName.Inventory]: CatalogResponseSchema,
  [LabDataSchemaName.Layout]: LayoutResponseSchema,
} satisfies Record<LabDataRead["section"], typeof CatalogResponseSchema | typeof LayoutResponseSchema>;
class LabDataGetCommand extends ConnectedCliCommand<LabDataRead> {
  protected override parseInput(options: ReadonlyMap<string, string>): LabDataRead {
    const section = options.get("section"), id = options.get("id"), cursor = options.get("cursor"), limit = options.get("limit");
    if (limit !== undefined && !/^[1-9]\d*$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    return validInput(validateLabDataRead({ section, ...(id === undefined ? {} : { id }),
      ...(cursor === undefined ? {} : { cursor }), ...(limit === undefined ? {} : { limit: Number(limit) }) }));
  }
  override request({ client }: CliContext, input: LabDataRead): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: catalogQueryPath(input.section, input), response_schema: labDataResponses[input.section], timeout_ms });
  }
}
type LayoutGetInput = Static<typeof LayoutGetInputSchema>;
class LayoutGetCommand extends ConnectedCliCommand<LayoutGetInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): LayoutGetInput {
    const task_id = options.get("task-id"), limit = options.get("limit"), cursor = options.get("cursor");
    if (limit !== undefined && !/^[1-9]\d*$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    return validInput(validateLayoutGet({
      ...(task_id === undefined ? {} : { task_id }),
      ...(limit === undefined ? {} : { limit: Number(limit) }),
      ...(cursor === undefined ? {} : { cursor }),
    }));
  }
  override request({ client }: CliContext, { task_id, limit, cursor }: LayoutGetInput): Promise<ClientResult<unknown>> {
    const query = new URLSearchParams();
    if (task_id !== undefined) query.set("task_id", task_id.toLowerCase());
    if (limit !== undefined) query.set("limit", String(limit));
    if (cursor !== undefined) query.set("cursor", cursor);
    return client.request({ method: HttpMethod.Get, path: `/layout${query.size ? `?${query}` : ""}`, response_schema: LayoutResponseSchema, timeout_ms });
  }
}
const validateVisionList = createValidator(PageInputSchema);
type VisionListInput = Static<typeof PageInputSchema>;
abstract class VisionListCommand extends ConnectedCliCommand<VisionListInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): VisionListInput {
    const limit = options.get("limit"), cursor = options.get("cursor");
    if (limit !== undefined && !/^[1-9][0-9]{0,15}$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    return validInput(validateVisionList({ ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }) }));
  }
}
class VisionModelListCommand extends VisionListCommand {
  override request({ client }: CliContext, input: VisionListInput) {
    return client.request({ method: HttpMethod.Get, path: visionListPath("/vision/models", input), response_schema: VisionModelListResponseSchema, timeout_ms });
  }
}
class VisionProjectListCommand extends VisionListCommand {
  override request({ client }: CliContext, input: VisionListInput) {
    return client.request({ method: HttpMethod.Get, path: visionListPath("/vision/projects", input), response_schema: VisionProjectListResponseSchema, timeout_ms });
  }
}
const validateReconciliationList = createValidator(ReconciliationListInputSchema);
type ReconciliationGetInput = { id: string; list: null } | { id: null; list: Static<typeof ReconciliationListInputSchema> };
class ReconciliationGetCommand extends ConnectedCliCommand<ReconciliationGetInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): ReconciliationGetInput {
    const id = options.get("reconciliation-id"), scope = options.get("scope"), limit = options.get("limit"), cursor = options.get("cursor");
    if (id !== undefined) {
      if (scope !== undefined || limit !== undefined || cursor !== undefined) fail(CliErrorCode.InvalidArguments);
      return { id: uuid(id), list: null };
    }
    if (limit !== undefined && !/^[1-9][0-9]{0,15}$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    const list = validInput(validateReconciliationList({ ...(scope === undefined ? {} : { scope }),
      ...(limit === undefined ? {} : { limit: Number(limit) }), ...(cursor === undefined ? {} : { cursor }) }));
    return { id: null, list };
  }
  override request({ client }: CliContext, input: ReconciliationGetInput): Promise<ClientResult<unknown>> {
    if (input.id !== null) return client.request({ method: HttpMethod.Get, path: `/reconciliations/${input.id}`,
      response_schema: ReconciliationResponseSchema, timeout_ms });
    const { scope, limit, cursor } = input.list;
    const params = new URLSearchParams();
    if (scope) params.set("scope", scope);
    if (limit !== undefined) params.set("limit", String(limit));
    if (cursor) params.set("cursor", cursor);
    return client.request({ method: HttpMethod.Get, path: `/reconciliations${params.size ? `?${params}` : ""}`,
      response_schema: ReconciliationListResponseSchema, timeout_ms });
  }
}
const validateReconciliationSubmit = createValidator(ReconciliationSubmitInputSchema);
type WriteOptions = Readonly<{ instance: string | undefined; request_id: string | undefined }>;
function writeOptions(options: ReadonlyMap<string, string>): WriteOptions {
  return { instance: options.get("service-instance-id"), request_id: options.get("request-id") };
}
function requireInstance(expected: string, current: string): void {
  if (expected !== current.toLowerCase()) fail(CliErrorCode.InstanceMismatch);
}
type ReconciliationSubmitOptions = WriteOptions & Readonly<{ reconciliation_id: string | undefined; observations: string | undefined }>;
class ReconciliationSubmitCommand extends ConnectedCliCommand<ReconciliationSubmitOptions> {
  protected override parseInput(options: ReadonlyMap<string, string>): ReconciliationSubmitOptions {
    return { ...writeOptions(options), reconciliation_id: options.get("reconciliation-id"), observations: options.get("observations") };
  }
  override async request({ client, service_instance_id }: CliContext, input: ReconciliationSubmitOptions): Promise<ClientResult<unknown>> {
    requireInstance(uuid(requiredValue(input.instance)), service_instance_id);
    const request_id = uuid(requiredValue(input.request_id));
    const raw = await readJsonInput(requiredValue(input.observations), CliErrorCode.InvalidArguments, CliErrorCode.InvalidArguments);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail(CliErrorCode.InvalidArguments);
    const { reconciliation_id, ...body } = validInput(validateReconciliationSubmit({ ...raw, reconciliation_id: requiredValue(input.reconciliation_id) }));
    return client.request({ method: HttpMethod.Post, path: `/reconciliations/${reconciliation_id.toLowerCase()}/observations`, request_id, body,
      response_schema: ApiWriteResponseSchema, timeout_ms });
  }
}
class VisionCapabilitiesCommand extends UnparameterizedCommand {
  override request({ client }: CliContext) {
    return client.request({ method: HttpMethod.Get, path: "/vision/capabilities", response_schema: VisionCapabilitiesResponseSchema, timeout_ms });
  }
}
class VisionModelGetCommand extends ConnectedCliCommand<string | undefined> {
  protected override parseInput(options: ReadonlyMap<string, string>): string | undefined { return options.get("model-id"); }
  override request({ client }: CliContext, input: string | undefined): Promise<ClientResult<unknown>> {
    const id = uuid(requiredValue(input));
    return client.request({ method: HttpMethod.Get, path: `/vision/models/${id}`, response_schema: VisionModelResponseSchema, timeout_ms });
  }
}
const validateVisionProjectGet = createValidator(VisionProjectGetInputSchema);
type VisionProjectGetInput = Static<typeof VisionProjectGetInputSchema>;
class VisionProjectGetCommand extends ConnectedCliCommand<VisionProjectGetInput> {
  protected override parseInput(options: ReadonlyMap<string, string>): VisionProjectGetInput {
    const version = required(options, "version");
    if (!/^[1-9][0-9]{0,15}$/u.test(version)) fail(CliErrorCode.InvalidArguments);
    return validInput(validateVisionProjectGet({ vision_project_id: required(options, "project-id"), vision_project_version: Number(version) }));
  }
  override request({ client }: CliContext, { vision_project_id, vision_project_version }: VisionProjectGetInput): Promise<ClientResult<unknown>> {
    const path = `/vision/projects/${vision_project_id.toLowerCase()}/versions/${vision_project_version}`;
    return client.request({ method: HttpMethod.Get, path, response_schema: VisionProjectResponseSchema, timeout_ms });
  }
}
const validateVisionProjectInput = createValidator(VisionProjectInputSchema);
class VisionProjectPreviewCommand extends ConnectedCliCommand<string> {
  protected override parseInput(options: ReadonlyMap<string, string>): string { return required(options, "project"); }
  override async request({ client }: CliContext, path: string): Promise<ClientResult<unknown>> {
    const raw = await readJsonInput(path, CliErrorCode.ProjectUnavailable, CliErrorCode.InvalidProject);
    const checked = validateVisionProjectInput(raw);
    if (!checked.valid) fail(CliErrorCode.InvalidProject);
    return client.request({ method: HttpMethod.Post, path: "/vision/projects/preview", body: checked.value,
      response_schema: VisionProjectPreviewResponseSchema, timeout_ms });
  }
}
const validateVisionProjectCreate = createValidator(VisionProjectCreateInputSchema);
type ProjectTarget = { path: string; fields: { expected_project_version?: number } };
type VisionProjectCreateOptions = WriteOptions & ProjectTarget & Readonly<{ project: string | undefined; reason: string | undefined; authorization_source: string | undefined }>;
class VisionProjectCreateCommand extends ConnectedCliCommand<VisionProjectCreateOptions> {
  protected target(_options: ReadonlyMap<string, string>): ProjectTarget { return { path: "/vision/projects", fields: {} }; }
  protected override parseInput(options: ReadonlyMap<string, string>): VisionProjectCreateOptions {
    return { ...writeOptions(options), ...this.target(options), project: options.get("project"), reason: options.get("reason"), authorization_source: options.get("authorization-source") };
  }
  override async request({ client, service_instance_id }: CliContext, input: VisionProjectCreateOptions): Promise<ClientResult<unknown>> {
    requireInstance(uuid(requiredValue(input.instance)), service_instance_id);
    const request_id = uuid(requiredValue(input.request_id));
    const project = await readJsonInput(requiredValue(input.project), CliErrorCode.ProjectUnavailable, CliErrorCode.InvalidProject);
    const checked = validateVisionProjectCreate({ project, reason: requiredValue(input.reason), authorization_source: requiredValue(input.authorization_source) });
    if (!checked.valid) fail(CliErrorCode.InvalidProject);
    return client.request({ method: HttpMethod.Post, path: input.path, request_id, body: { ...checked.value, ...input.fields },
      response_schema: ApiWriteResponseSchema, timeout_ms });
  }
}
class VisionProjectVersionCommand extends VisionProjectCreateCommand {
  protected override target(options: ReadonlyMap<string, string>): ProjectTarget {
    const id = uuid(required(options, "project-id")), version = positiveVersion(required(options, "expected-project-version"));
    return { path: `/vision/projects/${id}/versions`, fields: { expected_project_version: version } };
  }
}
class TaskPreviewCommand extends ConnectedCliCommand<string | undefined> {
  protected override parseInput(options: ReadonlyMap<string, string>): string | undefined { return options.get("plan"); }
  override async request({ client }: CliContext, path: string | undefined): Promise<ClientResult<unknown>> {
    const plan = await readPlan(requiredValue(path));
    return client.request({ method: HttpMethod.Post, path: "/plans/preview", body: { ...plan }, response_schema: PlanPreviewResponseSchema, timeout_ms });
  }
}
const checkPreflightInput = createValidator(PlanPreflightInputSchema);
type PreflightOptions = { plan: string; revision: number; purpose: string; mock: boolean; json: boolean };
class TaskPreflightCommand extends CliCommand<PreflightOptions> {
  override parseInput(options: ReadonlyMap<string, string>): PreflightOptions {
    const mock = options.get("mock") === "true", field = options.get("pico-field") === "true";
    const format = options.get("format") ?? "text";
    if (field === mock || !["text", "json"].includes(format)) return fail(CliErrorCode.InvalidArguments);
    return { mock, json: format === "json", purpose: required(options, "purpose"), revision: positiveVersion(required(options, "revision")),
      plan: required(options, "plan") };
  }
  override async execute(runtime: string, input: PreflightOptions): Promise<CliCommandResult> {
    const body: PlanPreflightInput = validInput(checkPreflightInput({ ...await readPlan(input.plan), revision: input.revision, mock: input.mock, purpose: input.purpose }));
    const { client } = await createLocalServiceClient(runtime);
    const value = await client.request({ method: HttpMethod.Post, path: "/plans/preflight", body, response_schema: PlanPreflightResponseSchema, timeout_ms });
    if (value.kind !== ClientResultKind.Response || !value.value.data) return { value, exit_code: 1 };
    return { value: input.json ? value : formatPreflight(value.value.data), exit_code: value.value.data.ready ? 0 : 1 };
  }
}
type TaskSubmitOptions = WriteOptions & Readonly<{ plan: string | undefined; mock: boolean }>;
class TaskSubmitCommand extends ConnectedCliCommand<TaskSubmitOptions> {
  protected override parseInput(options: ReadonlyMap<string, string>): TaskSubmitOptions {
    if (options.get("confirm") !== "true") fail(CliErrorCode.ConfirmationRequired);
    const field = options.get("pico-field") === "true";
    if (field && options.has("mock")) fail(CliErrorCode.InvalidArguments);
    if (!field) requireMockMode(options);
    return { ...writeOptions(options), plan: options.get("plan"), mock: !field };
  }
  override async request({ client, service_instance_id }: CliContext, input: TaskSubmitOptions): Promise<ClientResult<unknown>> {
    requireInstance(uuid(requiredValue(input.instance)), service_instance_id);
    const request_id = requestId(input.request_id);
    const plan = await readPlan(requiredValue(input.plan));
    return client.request({ method: HttpMethod.Post, path: "/tasks", body: { ...plan, confirm: true, mock: input.mock },
      request_id, response_schema: ApiWriteResponseSchema, timeout_ms });
  }
}
class TaskStatusCommand extends ConnectedCliCommand<string | undefined> {
  protected override parseInput(options: ReadonlyMap<string, string>): string | undefined { return options.get("task-id"); }
  override request({ client }: CliContext, id: string | undefined): Promise<ClientResult<unknown>> {
    return client.request({ method: HttpMethod.Get, path: `/tasks/${uuid(requiredValue(id))}`,
      response_schema: TaskResponseSchema, timeout_ms });
  }
}
type TaskLogsInput = Static<typeof TaskLogsGetInputSchema>;
class TaskPageCommand extends ConnectedCliCommand<TaskLogsInput> {
  constructor(private readonly path: string, private readonly schema: typeof TaskLogsResponseSchema | typeof VisionResultsResponseSchema | typeof VisionArtifactListResponseSchema) { super(); }
  protected override parseInput(options: ReadonlyMap<string, string>): TaskLogsInput {
    const limit = options.get("limit");
    if (limit !== undefined && !/^[1-9]\d*$/u.test(limit)) fail(CliErrorCode.InvalidArguments);
    return validInput(validateTaskLogs({ task_id: required(options, "task-id"),
      limit: limit === undefined ? undefined : Number(limit), cursor: options.get("cursor") }));
  }
  override request({ client }: CliContext, input: TaskLogsInput): Promise<ClientResult<unknown>> {
    const query = new URLSearchParams();
    if (input.limit !== undefined) query.set("limit", String(input.limit));
    if (input.cursor !== undefined) query.set("cursor", input.cursor);
    return client.request({ method: HttpMethod.Get, path: `/tasks/${input.task_id.toLowerCase()}/${this.path}${query.size ? `?${query}` : ""}`,
      response_schema: this.schema, timeout_ms });
  }
}
type ParsedControlInput = TaskControlInput | ManagementResumeInput | TitrationBudgetManagementInput;
type TaskControlOptions = Readonly<{ control: ParsedControlInput; instance: string; request_id: string }>;
function readTaskControl(options: ReadonlyMap<string, string>): TaskControlInput {
  const version = required(options, "expected-task-version");
  if (!/^[1-9]\d*$/u.test(version)) fail(CliErrorCode.InvalidArguments);
  return { task_id: required(options, "task-id"), expected_task_version: Number(version) };
}

abstract class TaskControlCommand extends ConnectedCliCommand<TaskControlOptions> {
  constructor(private readonly operation: TaskControlOperation | "budget-revisions") { super(); }

  protected override parseInput(options: ReadonlyMap<string, string>): TaskControlOptions {
    const control = this.parseControl(options);
    return { control, instance: uuid(required(options, "service-instance-id")), request_id: requestId(options.get("request-id")) };
  }

  protected abstract parseControl(options: ReadonlyMap<string, string>): ParsedControlInput;

  override request({ client, service_instance_id }: CliContext, input: TaskControlOptions): Promise<ClientResult<unknown>> {
    requireInstance(input.instance, service_instance_id);
    const { task_id, ...body } = input.control;
    return client.request({ method: HttpMethod.Post, path: `/tasks/${task_id.toLowerCase()}/${this.operation}`, body,
      request_id: input.request_id, response_schema: ApiWriteResponseSchema, timeout_ms });
  }
}
class WaitControlCommand extends TaskControlCommand {
  constructor(operation: TaskCommitOperation.Pause | TaskCommitOperation.Cancel) { super(operation); }

  protected override parseControl(options: ReadonlyMap<string, string>): TaskControlInput {
    return validInput(validateWaitControl(readTaskControl(options)));
  }
}
function resumeFields(options: ReadonlyMap<string, string>) {
  const revision = required(options, "expected-plan-revision");
  if (!/^[1-9]\d*$/u.test(revision)) fail(CliErrorCode.InvalidArguments);
  return { expected_plan_revision: Number(revision), pause_id: required(options, "pause-id") };
}
class ResumeCommand extends TaskControlCommand {
  constructor() { super(TaskCommitOperation.Resume); }
  protected override parseControl(options: ReadonlyMap<string, string>): TaskControlInput | ManagementResumeInput {
    const control = readTaskControl(options);
    if (!options.has("expected-plan-revision") && !options.has("pause-id") && !options.has("residue-disposition")) return validInput(validateWaitControl(control));
    const disposition = options.get("residue-disposition");
    let parsed: unknown;
    if (disposition !== undefined) {
      try { parsed = JSON.parse(disposition); } catch { fail(CliErrorCode.InvalidArguments); }
    }
    const resume = validInput(validateManagementResume({ ...control, ...resumeFields(options),
      ...(disposition !== undefined && { residue_disposition: parsed }) }));
    return { ...resume, pause_id: resume.pause_id.toLowerCase() };
  }
}
class BudgetRevisionCommand extends TaskControlCommand {
  constructor() { super("budget-revisions"); }
  protected override parseControl(options: ReadonlyMap<string, string>): TitrationBudgetManagementInput {
    const revision = validInput(validateBudgetRevision({ ...readTaskControl(options), ...resumeFields(options),
      declared_current_volume_ml: Number(required(options, "declared-current-volume-ml")),
      additional_budget_ml: Number(required(options, "additional-budget-ml")),
      reason: required(options, "reason"), authorization_source: required(options, "authorization-source"),
      resume_after_revision: options.get("resume-after-revision") === "true" }));
    return { ...revision, pause_id: revision.pause_id.toLowerCase() };
  }
}
type RequestStatusOptions = Readonly<{ purpose: string | undefined; request_id: string | undefined }>;
class RequestStatusCommand extends ConnectedCliCommand<RequestStatusOptions> {
  protected override parseInput(options: ReadonlyMap<string, string>): RequestStatusOptions {
    return { purpose: options.get("purpose"), request_id: options.get("request-id") };
  }
  override request({ client }: CliContext, input: RequestStatusOptions): Promise<ClientResult<unknown>> {
    const purpose = validInput(validatePurpose(requiredValue(input.purpose)));
    const request_id = uuid(requiredValue(input.request_id));
    return client.request({ method: HttpMethod.Get, path: `/requests/${purpose}/${request_id}`, response_schema: RequestResponseSchema, timeout_ms });
  }
}
const commands: Readonly<Record<CliCommandKind, Pick<CliCommand<never>, "run">>> = Object.freeze({
  [CliCommandKind.ServiceLogs]: new TimelineCommand(serviceTimeline),
  [CliCommandKind.ServiceDiagnostics]: new TimelineCommand(serviceDiagnostics),
  [CliCommandKind.Init]: new InitCommand(),
  [CliCommandKind.ConfigReload]: new ConfigReloadCommand(),
  [CliCommandKind.ConfigGet]: new ConfigGetCommand(),
  [CliCommandKind.ServiceStatus]: new ServiceStatusCommand(),
  [CliCommandKind.ServiceRun]: new ServiceRunCommand(),
  [CliCommandKind.CredentialRotate]: new CredentialCommand(CredentialOperation.Rotate),
  [CliCommandKind.CredentialRevoke]: new CredentialCommand(CredentialOperation.Revoke),
  [CliCommandKind.ServiceStop]: new ServiceStopCommand(),
  [CliCommandKind.DeviceStatus]: new DeviceStatusCommand(),
  [CliCommandKind.DataEdit]: new LabDataEditCommand(),
  [CliCommandKind.DataImport]: new LabDataImportCommand(),
  [CliCommandKind.DataExport]: new LabDataExportCommand(),
  [CliCommandKind.DataCommit]: new LabDataCommitCommand(),
  [CliCommandKind.DataPreview]: new LabDataPreviewCommand(),
  [CliCommandKind.DataGet]: new LabDataGetCommand(),
  [CliCommandKind.LayoutGet]: new LayoutGetCommand(),
  [CliCommandKind.ReconciliationGet]: new ReconciliationGetCommand(),
  [CliCommandKind.ReconciliationSubmit]: new ReconciliationSubmitCommand(),
  [CliCommandKind.VisionCapabilities]: new VisionCapabilitiesCommand(),
  [CliCommandKind.VisionModelList]: new VisionModelListCommand(),
  [CliCommandKind.VisionModelGet]: new VisionModelGetCommand(),
  [CliCommandKind.VisionProjectList]: new VisionProjectListCommand(),
  [CliCommandKind.VisionProjectGet]: new VisionProjectGetCommand(),
  [CliCommandKind.VisionProjectPreview]: new VisionProjectPreviewCommand(),
  [CliCommandKind.VisionProjectCreate]: new VisionProjectCreateCommand(),
  [CliCommandKind.VisionProjectVersion]: new VisionProjectVersionCommand(),
  [CliCommandKind.TaskPreview]: new TaskPreviewCommand(),
  [CliCommandKind.TaskPreflight]: new TaskPreflightCommand(),
  [CliCommandKind.TaskSubmit]: new TaskSubmitCommand(),
  [CliCommandKind.TaskStatus]: new TaskStatusCommand(),
  [CliCommandKind.TaskLogs]: new TaskPageCommand("logs", TaskLogsResponseSchema),
  [CliCommandKind.TaskArtifacts]: new TaskPageCommand("artifacts", VisionArtifactListResponseSchema),
  [CliCommandKind.TaskVisionResults]: new TaskPageCommand("vision-results", VisionResultsResponseSchema),
  [CliCommandKind.TaskPause]: new WaitControlCommand(TaskCommitOperation.Pause),
  [CliCommandKind.TaskResume]: new ResumeCommand(),
  [CliCommandKind.TaskReviseBudget]: new BudgetRevisionCommand(),
  [CliCommandKind.TaskCancel]: new WaitControlCommand(TaskCommitOperation.Cancel),
  [CliCommandKind.RequestStatus]: new RequestStatusCommand(),
});
async function execute(argv: readonly string[]): Promise<CliCommandResult> {
  const { command, options } = parse(argv);
  const runtime = required(options, "runtime"), handler = commands[command];
  const result = await handler.run(runtime, options);
  const followup = receiptFollowup(result.value, runtime);
  return followup ? { ...result, stderr: [result.stderr, followup].filter(Boolean).join("\n") } : result;
}

export async function runCli(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  try {
    if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
      const { words } = scanArguments(argv.filter(w => w !== "--help" && w !== "-h"));
      const help = cliHelp(words, commandOptions) ?? fail(CliErrorCode.InvalidArguments);
      console.log(help);
      return 0;
    }
    const result = await execute(argv);
    console.log(typeof result.value === "string" ? result.value : JSON.stringify(result.value));
    if (result.stderr) console.error(result.stderr);
    return cliBusinessExit(result.value, result.exit_code);
  } catch (error) {
    console.log(JSON.stringify({ kind: ClientResultKind.Failure, code: error instanceof LocalServiceClientError || error instanceof CliError ? error.code : CliErrorCode.ClientError }));
    return 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const code = await runCli();
  if (code !== 0) {
    await Promise.all([process.stdout, process.stderr].map(stream => new Promise<void>(done => { stream.write("", () => done()); })));
    process.exit(code);
  }
  process.exitCode = code;
}
