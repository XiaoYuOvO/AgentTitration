import { Type, type Static } from "@sinclair/typebox";
import { ClientPurpose, PositiveInteger, Uuid } from "../../../contracts/src/common.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { DeviceMode } from "../../../contracts/src/simulation.js";
import { ApiWriteResponseSchema, RequestResponseSchema, ServiceResponseSchema } from "../../../contracts/src/service-http.js";
import { ClientResultKind, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import type { ServiceConnection } from "../service-client.js";
import { waitForTask } from "../mcp/task-wait.js";
import { previewPlan } from "./application.js";
import { PlanLibrary } from "./library.js";
import { SavePlanSchema } from "./inputs.js";
import { businessData, planningBudget, PlanningError } from "./planning-view.js";
import { RunLibrary, type RunKey } from "./run-library.js";

export const RunSchema = Type.Object({ name: SavePlanSchema.properties.name, revision: PositiveInteger,
  mode: Type.Optional(Type.Union([Type.Literal(DeviceMode.Simulated), Type.Literal(DeviceMode.PicoField)], { description: "默认模拟。实机使用 pico_field。" })),
  confirm_field: Type.Optional(Type.Literal(true, { description: "仅在用户明确确认该草稿修订的实机执行后提供。" })),
  run_number: Type.Optional(Type.Integer({ minimum: 1, description: "同一修订首次运行或重试均用 1。用户明确要求再做一次时才递增。" })),
}, { additionalProperties: false });
export const AnalysisSchema = Type.Object({ task_id: Uuid,
  wait_seconds: Type.Optional(Type.Integer({ minimum: 0, maximum: 115, description: "等候终态的秒数，默认 100。超时继续查同一任务。" })),
}, { additionalProperties: false });

export class ExperimentRuns {
  private readonly runs: RunLibrary;
  constructor(private readonly directory: string) { this.runs = new RunLibrary(directory); }
  private async reserve(connection: ServiceConnection, key: RunKey, mock: boolean) {
    const existing = this.runs.find(key);
    if (existing) return { record: existing, created: false };
    const plan = new PlanLibrary(this.directory).query({ name: key.name });
    if (!("revision" in plan) || plan.revision !== key.revision) throw new DshClientError(DshClientCode.PlanRevisionConflict);
    const service = businessData(await connection.client.request({ method: HttpMethod.Get, path: "/service", response_schema: ServiceResponseSchema, timeout_ms: 10000 }));
    const matches = mock ? service.device_mode === DeviceMode.Simulated || service.device_mode === DeviceMode.PicoBench
      : service.device_mode === DeviceMode.PicoField;
    if (!matches) throw new PlanningError(ApiErrorCode.UnsupportedMode);
    if (!service.capabilities.task_submit) throw new PlanningError(ApiErrorCode.DeviceNotReady);
    const budget = planningBudget(businessData(await previewPlan(connection, plan)));
    return this.runs.reserve(key, connection.service_instance_id, plan, budget, mock);
  }
  async submit(connection: ServiceConnection, input: Static<typeof RunSchema>, signal: AbortSignal) {
    const { name, revision, run_number = 1 } = input, key = { name, revision, run_number };
    const mock = input.mode !== DeviceMode.PicoField;
    if (!mock && !input.confirm_field) throw new PlanningError(ApiErrorCode.PreconditionFailed);
    const { record, created } = await this.reserve(connection, key, mock);
    if (record.mock !== mock) throw new PlanningError(ApiErrorCode.RequestConflict);
    let task = record.task_id;
    if (!task && record.instance !== connection.service_instance_id) throw new PlanningError(DshClientCode.InstanceMismatch);
    if (!task && !created) {
      const prior = await connection.client.request({ method: HttpMethod.Get, path: `/requests/${ClientPurpose.Mcp}/${record.request_id}`,
        response_schema: RequestResponseSchema, timeout_ms: 10000 });
      if (!(prior.kind === ClientResultKind.Response && prior.status === 404)) {
        const recovered = businessData(prior);
        if (!recovered.task_id) throw new PlanningError(recovered.error?.code ?? "RUN_OUTCOME_PENDING");
        task = recovered.task_id;
      }
    }
    if (!task) {
      if (signal.aborted) throw new DshClientError(DshClientCode.Cancelled);
      const accepted = businessData(await connection.client.request({ method: HttpMethod.Post, path: "/tasks",
        body: { move_list: record.plan.move_list, initial_volumes_ml: record.plan.initial_volumes_ml ?? {}, confirm: true, mock: record.mock },
        request_id: record.request_id, response_schema: ApiWriteResponseSchema, timeout_ms: 10000 }));
      if (!accepted.task_id) throw new PlanningError(accepted.error?.code ?? "RUN_OUTCOME_PENDING");
      task = accepted.task_id;
    }
    this.runs.bind(record.request_id, task);
    return { ...key, task_id: task, simulated: record.mock, reused: !created };
  }
  async analyze(connection: ServiceConnection, input: Static<typeof AnalysisSchema>, signal: AbortSignal) {
    const key = input.task_id.toLowerCase();
    const record = this.runs.byTask(key);
    if (!record) throw new PlanningError(ApiErrorCode.NotFound);
    const reply = await waitForTask(connection, key, (input.wait_seconds ?? 100) * 1000, signal);
    const task = businessData(reply);
    return { name: record.plan.name, revision: record.plan.revision, task_id: key, simulated: record.mock,
      status: task.status, fresh: reply.fresh, wait_result: reply.return_reason, finished_at: task.finished_at,
      ...("pruned" in task ? { pruned: true } : { action_index: task.action_index, blocked: task.execution_blocked,
        allowed_operations: task.allowed_operations, budgets: task.budgets.map(b => ({ action_index: b.action_index, used_steps: b.used_steps, reserved_steps: b.reserved_steps })) }),
      planned: record.budget, measurement: "未取得逐管实测液量" };
  }
}
