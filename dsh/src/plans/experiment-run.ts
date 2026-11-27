import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid } from "../../../contracts/src/common.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { ApiWriteResponseSchema, RequestResponseSchema } from "../../../contracts/src/service-http.js";
import { ClientResultKind, ClientWriteOutcome, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import type { ServiceConnection } from "../service-client.js";
import { waitForTask } from "../mcp/task-wait.js";
import { preflightPlan, previewPlan } from "./application.js";
import { PlanLibrary } from "./library.js";
import { SavePlanSchema } from "./inputs.js";
import { businessData, planningBudget, planningFailure, PlanningError, type RunReceipt } from "./planning-view.js";
import { acceptedTaskId } from "./accepted-task.js";
import { isUnsentTitrationPause } from "./unsent-titration-pause.js";
import { runZh } from "../client/run-labels.js";
import { RunLibrary, type RunKey } from "./run-library.js";
import { PauseReason } from "../../../contracts/src/task-state.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { TaskView } from "../../../contracts/src/service-requests.js";

export function residueResumeIdentity(task: TaskView, service_instance_id: string) {
  if (task.pause?.reason !== PauseReason.ResidueRemaining) return {};
  const progress = task.progress;
  const identity = { task_id: task.task_id, service_instance_id, expected_task_version: task.task_version,
    expected_plan_revision: task.plan_revision, pause_id: task.pause.pause_id };
  if (progress?.action === ActionType.Titrate && progress.endpoint)
    return { residue_resume: { ...identity, residue_disposition: { endpoint_event_id: progress.endpoint.event_id } } };
  if (progress?.action === ActionType.Dropwise)
    return { residue_resume: { ...identity, residue_disposition: { action_id: progress.action_id } } };
  return {};
}

export const DraftPreflightSchema = Type.Object({ name: SavePlanSchema.properties.name, revision: PositiveInteger,
  mode: Type.Optional(Type.Union([Type.Literal(DeviceMode.Simulated), Type.Literal(DeviceMode.PicoField)], { description: "默认模拟。实机使用 pico_field。" })),
}, { additionalProperties: false });
export const RunSchema = Type.Object({ ...DraftPreflightSchema.properties,
  confirm_field: Type.Optional(Type.Literal(true, { description: "仅在用户明确确认该草稿修订的实机执行后提供。" })),
  run_number: Type.Optional(Type.Integer({ minimum: 1, description: "同一修订首次运行或重试均用 1。用户明确要求再做一次时才递增。" })),
}, { additionalProperties: false });
export const AnalysisSchema = Type.Object({ task_id: Uuid,
  wait_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 115, description: "等候终态的秒数，默认 100。超时继续查同一任务。" })),
}, { additionalProperties: false });

export class ExperimentRuns {
  private readonly runs: RunLibrary;
  constructor(private readonly directory: string) { this.runs = new RunLibrary(directory); }
  private async inspect(connection: ServiceConnection, name: string, revision: number, mock: boolean) {
    const plan = new PlanLibrary(this.directory).query({ name });
    if (!("revision" in plan) || plan.revision !== revision) throw new DshClientError(DshClientCode.PlanRevisionConflict);
    const report = businessData(await preflightPlan(connection, plan, { revision, mock, purpose: ClientPurpose.Mcp }));
    return { plan, report };
  }
  async preflight(connection: ServiceConnection, input: Static<typeof DraftPreflightSchema>) {
    const { report } = await this.inspect(connection, input.name, input.revision, input.mode !== DeviceMode.PicoField);
    return { name: input.name, ...report };
  }
  private async reserve(connection: ServiceConnection, key: RunKey, mock: boolean) {
    const existing = this.runs.find(key);
    if (existing) return { record: existing, created: false };
    const { plan, report } = await this.inspect(connection, key.name, key.revision, mock);
    if (!report.ready) throw new PlanningError(report.issues[0]?.code ?? ApiErrorCode.PreconditionFailed, undefined,
      report.issues.map(issue => issue.resource), report.issues);
    const budget = planningBudget(businessData(await previewPlan(connection, plan)));
    return this.runs.reserve(key, connection.service_instance_id, plan, budget, mock);
  }
  private async locate(connection: ServiceConnection, id: string, instance: string) {
    const prior = await connection.client.request({ method: HttpMethod.Get, path: `/requests/${ClientPurpose.Mcp}/${id}`,
      response_schema: RequestResponseSchema, timeout_ms: 10000 });
    if (prior.kind === ClientResultKind.Response && prior.status === 404) {
      if (instance !== connection.service_instance_id) throw new PlanningError(DshClientCode.InstanceMismatch);
      return null;
    }
    const recovered = businessData(prior);
    if (recovered.service_instance_id !== instance)
      throw new PlanningError(DshClientCode.InstanceMismatch);
    const task = acceptedTaskId(recovered);
    if (!task) {
      const failure = planningFailure(recovered.error?.code ?? DshClientCode.RunOutcomePending, recovered.error?.details ?? null, recovered.error?.message);
      failure.receipt = { service_instance_id: instance, request_id: id, task_id: recovered.task_id, request_registered: true, write_outcome: null };
      throw failure;
    }
    return task;
  }
  private async send(connection: ServiceConnection, record: NonNullable<ReturnType<RunLibrary["find"]>>, signal: AbortSignal, receipt: RunReceipt) {
    if (signal.aborted) {
      receipt.write_outcome = ClientWriteOutcome.NotSent;
      throw new DshClientError(DshClientCode.Cancelled);
    }
    const known = this.runs.beginSend(record.request_id, record.instance);
    if (known) return known;
    const reply = await connection.client.request({ method: HttpMethod.Post, path: "/tasks",
      body: { move_list: record.plan.move_list, initial_volumes_ml: record.plan.initial_volumes_ml ?? {}, confirm: true, mock: record.mock, revision: record.plan.revision },
      request_id: record.request_id, response_schema: ApiWriteResponseSchema, timeout_ms: 15000 }, signal);
    if (reply.kind === ClientResultKind.Response) receipt.request_registered = reply.value.request_registered ?? null;
    else receipt.write_outcome = reply.write_outcome ?? ClientWriteOutcome.Uncertain;
    if ((reply.kind === ClientResultKind.Response && reply.value.request_registered === false && reply.value.error) ||
      (reply.kind === ClientResultKind.Failure && reply.write_outcome === ClientWriteOutcome.NotSent))
      this.runs.unregistered(record.request_id, record.instance);
    const accepted = businessData(reply);
    const task = acceptedTaskId(accepted);
    receipt.task_id = accepted.task_id;
    if (!task) throw planningFailure(accepted.error?.code ?? DshClientCode.RunOutcomePending, accepted.error?.details ?? null, accepted.error?.message);
    return task;
  }
  async submit(connection: ServiceConnection, input: Static<typeof RunSchema>, signal: AbortSignal) {
    const { name, revision, run_number = 1 } = input, key = { name, revision, run_number };
    const mock = input.mode !== DeviceMode.PicoField;
    if (!mock && !input.confirm_field) throw new PlanningError(ApiErrorCode.PreconditionFailed);
    const { record, created } = await this.reserve(connection, key, mock);
    const receipt: RunReceipt = { service_instance_id: record.instance, request_id: record.request_id, task_id: record.task_id,
      request_registered: null, write_outcome: null };
    try {
      if (record.mock !== mock) throw new PlanningError(ApiErrorCode.RequestConflict);
      const local = connection.service_instance_id === record.instance ? record.task_id : null;
      const prior = local ?? (created ? null : await this.locate(connection, record.request_id, record.instance));
      const task = prior ?? await this.send(connection, record, signal, receipt);
      this.runs.bind(record.request_id, task);
      return { ...key, ...receipt, task_id: task, request_registered: true, simulated: record.mock, reused: !created };
    } catch (error) {
      const failure = error instanceof PlanningError ? error : new PlanningError(error instanceof DshClientError ? error.code : DshClientCode.ClientError);
      failure.receipt ??= receipt;
      throw failure;
    }
  }
  async analyze(connection: ServiceConnection, input: Static<typeof AnalysisSchema>, signal: AbortSignal) {
    const key = input.task_id.toLowerCase();
    const record = this.runs.byTask(key);
    if (!record) throw new PlanningError(ApiErrorCode.NotFound);
    const reply = await waitForTask(connection, key, (input.wait_seconds ?? 100) * 1000, signal);
    const task = businessData(reply);
    return { name: record.plan.name, revision: record.plan.revision, task_id: key, simulated: record.mock,
      status: task.status, fresh: reply.fresh, wait_result: reply.return_reason, finished_at: task.finished_at,
      ...("pruned" in task ? { pruned: true } : { action_index: task.action_index, blocked: task.execution_blocked, ...residueResumeIdentity(task, connection.service_instance_id),
        ...(isUnsentTitrationPause(task) ? { pause_reason: task.pause!.reason, next_action: runZh.runsUnsentTitration } : {}),
        allowed_operations: task.allowed_operations, budgets: task.budgets.map(b => ({ action_index: b.action_index, used_steps: b.used_steps, reserved_steps: b.reserved_steps })) }),
      planned: record.budget, measurement: "未取得逐管实测液量" };
  }
}
