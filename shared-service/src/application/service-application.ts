import type { ApiError, Principal, RequestContext } from "../../../contracts/src/runtime.js";
import type { Plan } from "../../../contracts/src/plan.js";
import { PlanPreviewInputSchema, RequestGetInputSchema, TaskGetInputSchema, TaskSubmitInputSchema } from "../../../contracts/src/service-requests.js";
import type { OperationInput, OperationOutput, QueryOperation, QueryResult, SubmitOperation, TaskAcceptedView, TaskSubmitInput, TaskView } from "../../../contracts/src/service-requests.js";
import type { SimulationSnapshot } from "../../../contracts/src/simulation-snapshot.js";
import type { SimulationTaskEntity } from "../../../contracts/src/simulation-task.js";
import type { TaskAcceptanceResources } from "../../../contracts/src/task-acceptance-resources.js";
import { createDefaultPlanLimits } from "../../../contracts/src/snapshot-validation.js";
import { createValidator } from "../../../contracts/src/validation.js";
import { fillPlanDefaults } from "../domain/fixed-plan.js";
import { analyzeTaskAcceptanceResources } from "../domain/task-acceptance-resources.js";
import type { AdmissionExecution, AdmissionResult, RequestAdmissionPort, SerialCoordinator } from "../ports/admission.js";
import type { Clock } from "../ports/clock.js";
import type { ServiceApplicationPort } from "../ports/requests.js";
import type { SimulationBusinessPort } from "../ports/storage.js";
import type { ActionContext } from "./actions/action-command.js";
import { driveServiceTask } from "./service-task-drivers.js";
import type { PreparedServiceTask } from "./service-task-drivers.js";
import { buildResourceTaskAcceptance, TaskAcceptanceError } from "./tasks/task-acceptance.js";
import type { UvTaskExecutor } from "./tasks/uv-task-executor.js";
import { reserveUvTask } from "./tasks/uv-task-reserve.js";
import { UvTransitionError } from "./tasks/uv-task-types.js";

export type ServiceApplicationOptions = Readonly<{
  service_instance_id: string; initial_active_task_id: string | null; admission: RequestAdmissionPort; store: SimulationBusinessPort;
  authorize: (principal: Principal, capability: "task_manage" | "task_read") => ApiError | null;
  validateCurrentIdentity: (principal: Principal) => ApiError | null; clock: Clock; uuid: () => string;
  storage: () => Readonly<{ writable: boolean; storage_epoch: number }>;
  resources: () => Readonly<{ snapshot: SimulationSnapshot; resources: TaskAcceptanceResources }>;
  context: (task: SimulationTaskEntity) => Omit<ActionContext, "task" | "now_ms" | "execution_identity">;
  uv_factory: (input: Readonly<{ store: SimulationBusinessPort; snapshot: SimulationSnapshot }>) => Pick<UvTaskExecutor, "execute">;
}>;
const validateSubmit = createValidator(TaskSubmitInputSchema), validatePreview = createValidator(PlanPreviewInputSchema);
const validateTaskGet = createValidator(TaskGetInputSchema), validateRequestGet = createValidator(RequestGetInputSchema);
const error = (code: string, message: string, details: ApiError["details"] = null): ApiError => ({ code, message, details });
const rejected = (failure: ApiError) => ({ status: "rejected" as const, request_registered: false as const, error: failure });
const terminal = (task: SimulationTaskEntity) => ["succeeded", "failed", "cancelled"].includes(task.value.status);
type Queries = { [K in QueryOperation]: (principal: Principal, input: OperationInput<K>) => QueryResult<OperationOutput<K>> };

export class ServiceApplication implements ServiceApplicationPort {
  private readonly options: ServiceApplicationOptions;
  private tail: Promise<void> = Promise.resolve();
  private readonly serial: SerialCoordinator = { run: <T>(operation: () => T | Promise<T>): Promise<T> => {
    const result = this.tail.then(operation); this.tail = result.then(() => {}, () => {}); return result;
  } };
  private readonly commits: SimulationBusinessPort;
  private active: string | null;
  private readonly blocked = new Map<string, string>();
  private readonly background = new Set<Promise<void>>();
  private readonly queries: Queries = {
    "plan.preview": (principal, input) => {
      const invalid = this.options.authorize(principal, "task_read");
      if (invalid) return { status: "rejected", error: invalid };
      const checked = validatePreview(input);
      if (!checked.valid) return { status: "rejected", error: error("INVALID_PLAN", "计划结构无效。", checked.issues) };
      try {
        const fixed = this.options.resources();
        const analysis = analyzeTaskAcceptanceResources(checked.value, fixed.snapshot, fixed.resources, createDefaultPlanLimits());
        return analysis.valid ? { status: "ok", data: analysis.value.analysis }
          : { status: "rejected", error: error("INVALID_PLAN", "计划未通过分析。", analysis.issues) };
      } catch { return { status: "rejected", error: error("INVALID_CONFIGURATION", "固定模拟资源不可用。") }; }
    },
    "task.get": (principal, input) => {
      const invalid = this.options.authorize(principal, "task_read");
      if (invalid) return { status: "rejected", error: invalid };
      const checked = validateTaskGet(input);
      if (!checked.valid) return { status: "rejected", error: error("INVALID_REQUEST", "任务标识无效。") };
      const task = this.options.store.readTask(checked.value.task_id.toLowerCase());
      return task ? { status: "ok", data: this.view(task) } : { status: "rejected", error: error("NOT_FOUND", "任务不存在。") };
    },
    "request.get": (principal, input) => {
      const checked = validateRequestGet(input);
      if (!checked.valid) return { status: "rejected", error: error("INVALID_REQUEST", "请求标识或用途无效。") };
      if (principal.purpose === "vision" && checked.value.purpose !== "vision") {
        return { status: "rejected", error: error("PERMISSION_DENIED", "当前用途只能读取自己的请求。") };
      }
      const found = this.options.admission.get(checked.value.purpose, checked.value.request_id);
      return found ? { status: "ok", data: found } : { status: "rejected", error: error("NOT_FOUND", "请求不存在。") };
    },
  };

  constructor(options: ServiceApplicationOptions) {
    if (options.initial_active_task_id === undefined) throw new Error("必须显式提供恢复后的实验名额。");
    this.options = { ...options }; this.active = options.initial_active_task_id;
    if (this.active !== null) this.blocked.set(this.active, "RECOVERY_REQUIRED");
    this.commits = { commit: (draft) => this.serial.run(() => this.options.store.commit(draft)),
      readTask: (id) => this.options.store.readTask(id), readDevice: (id) => this.options.store.readDevice(id),
      readInventory: (id) => this.options.store.readInventory(id) };
  }
  async query<K extends QueryOperation>(operation: K, principal: Principal, input: OperationInput<K>): Promise<QueryResult<OperationOutput<K>>> {
    const invalid = this.options.validateCurrentIdentity(principal);
    return invalid ? { status: "rejected", error: invalid } : this.queries[operation](principal, input);
  }
  submit<K extends SubmitOperation>(_operation: K, context: RequestContext, input: OperationInput<K>): Promise<AdmissionResult<OperationOutput<K>>> {
    return this.submitTask(context, input);
  }
  async drain(): Promise<void> { await Promise.all([...this.background]); }

  private async submitTask(context: RequestContext, input: TaskSubmitInput): Promise<AdmissionResult<TaskAcceptedView>> {
    const invalid = this.options.authorize(context.principal, "task_manage") ?? this.options.validateCurrentIdentity(context.principal);
    if (invalid) return rejected(invalid);
    if (context.service_instance_id.toLowerCase() !== this.options.service_instance_id.toLowerCase()) return rejected(error("INSTANCE_MISMATCH", "请求关联的服务实例已变化。"));
    const checked = validateSubmit(input);
    if (!checked.valid) return rejected(error("INVALID_REQUEST", "提交结构无效。", checked.issues));
    if (checked.value.mock === false) return rejected(error("UNSUPPORTED_MODE", "当前入口只执行模拟任务。"));
    const submitted_plan: Plan = { move_list: checked.value.move_list,
      ...(checked.value.initial_volumes_ml === undefined ? {} : { initial_volumes_ml: checked.value.initial_volumes_ml }) };
    const fixed_plan = fillPlanDefaults(submitted_plan), actions = fixed_plan.move_list;
    if (!actions.every((action) => action.action === "等待") && !(actions.length === 1 && actions[0]?.action === "UV")) {
      return rejected(error("UNSUPPORTED_ACTION", "当前入口支持全等待计划或单UV。"));
    }
    let prepared: PreparedServiceTask | null = null, launch: PreparedServiceTask | null = null;
    const result = await this.serial.run(() => this.options.admission.admit<TaskAcceptedView>({ context, operation: "task.submit",
      canonical_content: { ...fixed_plan, mock: true, confirm: true }, control_priority: false }, {
      validateCurrentIdentity: (principal) => this.options.authorize(principal, "task_manage") ?? this.options.validateCurrentIdentity(principal),
      check: () => {
        if (!this.options.storage().writable) return error("STORAGE_UNAVAILABLE", "权威存储当前不可写。");
        if (this.active !== null) return error("EXPERIMENT_BUSY", "当前实验仍占用名额。", { task_id: this.active });
        try { prepared = this.prepare(context, submitted_plan); return null; }
        catch (failure) {
          if (failure instanceof TaskAcceptanceError) return error("INVALID_PLAN", "计划未通过准入校验。", failure.issues);
          if (failure instanceof UvTransitionError) return error(failure.code, "UV执行前置条件未满足。", failure.pause ?? null);
          return error("INVALID_CONFIGURATION", "固定模拟资源不可用。");
        }
      },
      execute: async (): Promise<AdmissionExecution<TaskAcceptedView>> => {
        if (prepared === null) throw new Error("受理候选缺失。");
        const task = prepared.draft.changes[0].replacement, task_id = task.entity_id, gate = this.options.storage();
        this.active = task_id;
        let committed;
        try { committed = await this.options.store.commit(prepared.draft); }
        catch { return this.unknownAcceptance(task_id, "COMMIT_OUTCOME_UNKNOWN"); }
        if (committed.status !== "durable" && committed.status !== "already_committed") return this.unknownAcceptance(task_id, "ACCEPT_NOT_DURABLE");
        const after = this.options.storage(), persisted = this.options.store.readTask(task_id);
        if (!after.writable || after.storage_epoch !== gate.storage_epoch || committed.receipt.storage_epoch !== gate.storage_epoch
          || (committed.status === "already_committed" && committed.commit_id !== prepared.draft.commit_id)
          || persisted?.version !== 1 || persisted.value.status !== "accepted") return this.unknownAcceptance(task_id, "ACCEPT_PUBLICATION_UNAVAILABLE");
        launch = prepared;
        return { status: "succeeded", task_id, result: { task_id, mock: true, status: "accepted", task_version: 1,
          plan_revision: 1, progress_seq: 0, created_at: persisted.value.created_at }, error: null };
      },
    }));
    if (launch !== null) this.start(launch);
    return result;
  }
  private prepare(context: RequestContext, submitted_plan: Plan): PreparedServiceTask {
    const fixed = this.options.resources(), task_id = this.options.uuid(), action_ids = submitted_plan.move_list.map(() => this.options.uuid());
    const correlation = { purpose: context.principal.purpose, session_id: context.principal.session_id,
      request_id: context.request_id.toLowerCase(), task_id, operation_id: this.options.uuid() };
    const draft = buildResourceTaskAcceptance({ submitted_plan, ...fixed,
      context: { task_id, action_ids, commit_id: this.options.uuid(), now_ms: this.options.clock.now(), correlation } });
    const node_ids = action_ids.map(() => this.options.uuid());
    if (submitted_plan.move_list[0]?.action !== "UV") return { draft, node_ids, uv: null };
    const execution_identity = { unit_id: this.options.uuid(), operation_id: this.options.uuid(), pause_id: this.options.uuid() };
    const identity = { action_id: action_ids[0]!, action_index: 0, node_id: node_ids[0]! }, task = draft.changes[0].replacement;
    reserveUvTask({ ...this.options.context(task), task, now_ms: this.options.clock.now(), execution_identity }, identity);
    return { draft, node_ids, uv: { task_id, identity, execution_identity, reserve_commit_id: this.options.uuid(),
      settle_commit_id: this.options.uuid(), correlation } };
  }
  private unknownAcceptance(task_id: string, code: string): AdmissionExecution<TaskAcceptedView> {
    this.blocked.set(task_id, code);
    return { status: "unknown", task_id, result: null, error: error("STORAGE_UNAVAILABLE", "任务创建结果尚未确认。") };
  }
  private start(prepared: PreparedServiceTask): void {
    const task_id = prepared.draft.changes[0].entity_id;
    const pending = driveServiceTask(this.options, prepared, this.commits).catch(() => "DRIVER_OUTCOME_UNKNOWN").then((code) => this.serial.run(() => {
      const task = this.options.store.readTask(task_id);
      if (task && terminal(task)) { if (this.active === task_id) this.active = null; this.blocked.delete(task_id); }
      else this.blocked.set(task_id, code ?? "TASK_NOT_TERMINAL");
    })).catch(() => { this.blocked.set(task_id, "DRIVER_OUTCOME_UNKNOWN"); });
    this.background.add(pending);
    void pending.then(() => this.background.delete(pending));
  }
  private view(entity: SimulationTaskEntity): TaskView {
    const task = entity.value;
    return { schema_version: task.schema_version, task_id: task.task_id, mock: task.mock, status: task.status,
      task_version: task.task_version, plan_revision: task.plan_revision, progress_seq: task.progress_seq, action_index: task.action_index,
      progress: task.progress, pause: task.pause, budgets: task.budgets, inflight_unit: task.inflight_unit,
      created_at: task.created_at, updated_at: task.updated_at, started_at: task.started_at, finished_at: task.finished_at,
      allowed_operations: [], execution_blocked: this.blocked.get(entity.entity_id) ?? null };
  }
}
