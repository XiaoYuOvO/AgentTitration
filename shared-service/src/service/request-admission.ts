import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { RequestStatus } from "../../../contracts/src/runtime.js";
import { AdmissionStatus } from "../ports/admission.js";
import { Uuid } from "../../../contracts/src/common.js";
import { createValidator } from "../../../contracts/src/validation.js";
import type { ApiError, ClientPurpose, JsonValue, RequestRecord } from "../../../contracts/src/runtime.js";
import type { AdmissionCallbacks, AdmissionExecution, AdmissionInput, AdmissionResult, RequestAdmissionPort } from "../ports/admission.js";

const validateUuid = createValidator(Uuid);
const error = (code: ApiErrorCode, message: string): ApiError => ({ code, message, details: null });
const rejected = (failure: ApiError) => ({ status: AdmissionStatus.Rejected as const, request_registered: false as const, error: failure });

const isJsonArray = (value: JsonValue): value is readonly JsonValue[] => Array.isArray(value);

function canonicalJson(value: JsonValue): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("业务数值必须有限。");
    return JSON.stringify(value);
  }
  if (isJsonArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError("业务内容必须为 JSON。");
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`).join(",")}}`;
}

type Entry = { canonical: string; record: RequestRecord };

export class RequestAdmission implements RequestAdmissionPort {
  #entries = new Map<string, Entry>();
  #locks = new Map<string, Promise<void>>();
  #normalCount = 0;
  #controlCount = 0;

  constructor(
    private readonly instanceId: string,
    private readonly limits: Readonly<{ normal: number; control: number }> = { normal: 100_000, control: 256 },
  ) {
    if (!validateUuid(instanceId).valid) throw new TypeError("服务实例标识无效。");
    this.instanceId = instanceId.toLowerCase();
    for (const limit of [limits.normal, limits.control]) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError("请求登记上限必须为非负安全整数。");
    }
    this.limits = { ...limits };
  }

  async #withKey<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    this.#locks.set(key, current);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.#locks.get(key) === current) this.#locks.delete(key);
    }
  }

  async admit<T extends JsonValue>(input: AdmissionInput, callbacks: AdmissionCallbacks<T>): Promise<AdmissionResult<T>> {
    const context = structuredClone(input.context);
    const identityError = () => callbacks.validateCurrentIdentity(context.principal)
      ?? (context.service_instance_id.toLowerCase() === this.instanceId ? null : error(ApiErrorCode.InstanceMismatch, "请求关联的服务实例已变化。"));
    const invalid = identityError();
    if (invalid !== null) return rejected(invalid);
    if (!validateUuid(context.request_id).valid) return rejected(error(ApiErrorCode.InvalidRequest, "请求标识无效。"));
    const requestId = context.request_id.toLowerCase();
    const operation = input.operation;
    let canonical: string;
    try {
      canonical = canonicalJson({ operation, content: input.canonical_content });
    } catch {
      return rejected(error(ApiErrorCode.InvalidRequest, "规范业务内容无效。"));
    }
    const key = `${context.principal.purpose}:${requestId}`;
    const control = input.control_priority;
    const reservation = await this.#withKey(key, async () => {
      const currentError = identityError();
      if (currentError !== null) return rejected(currentError);
      const existing = this.#entries.get(key);
      if (existing !== undefined) {
        return existing.canonical === canonical
          ? { status: AdmissionStatus.Duplicate as const, record: structuredClone(existing.record) as RequestRecord<T> }
          : rejected(error(ApiErrorCode.RequestConflict, "相同请求标识对应不同业务内容。"));
      }
      const capacityError = () => (control ? this.#controlCount >= this.limits.control : this.#normalCount >= this.limits.normal)
        ? error(ApiErrorCode.ResourceLimit, "请求登记容量已满。") : null;
      const full = capacityError();
      if (full !== null) return rejected(full);
      let precondition: ApiError | null;
      try {
        precondition = await callbacks.check();
      } catch {
        return rejected(error(ApiErrorCode.InternalError, "请求前置检查失败。"));
      }
      if (precondition !== null) return rejected(precondition);
      const afterCheck = identityError() ?? capacityError();
      if (afterCheck !== null) return rejected(afterCheck);
      const record: RequestRecord<T> = {
        purpose: context.principal.purpose, request_id: requestId, service_instance_id: this.instanceId,
        operation, request_registered: true, status: RequestStatus.Accepted, task_id: null, result: null, error: null,
      };
      this.#entries.set(key, { canonical, record });
      if (control) this.#controlCount++; else this.#normalCount++;
      return { status: AdmissionStatus.Accepted as const, record };
    });
    if (reservation.status !== AdmissionStatus.Accepted) return reservation;
    let execution: AdmissionExecution<T>;
    try {
      execution = await callbacks.execute();
    } catch {
      execution = { status: RequestStatus.Unknown, task_id: this.#entries.get(key)!.record.task_id, result: null, error: error(ApiErrorCode.InternalError, "请求处理结果不确定。") };
    }
    const entry = this.#entries.get(key)!;
    if (entry.record.status === RequestStatus.Accepted || (entry.record.status === RequestStatus.Running && execution.status !== RequestStatus.Accepted)) {
      this.update(context.principal.purpose, requestId, execution);
    }
    return { status: AdmissionStatus.Accepted, record: structuredClone(entry.record) as RequestRecord<T> };
  }

  get(purpose: ClientPurpose, requestId: string): RequestRecord | null {
    const entry = this.#entries.get(`${purpose}:${requestId.toLowerCase()}`);
    return entry === undefined ? null : structuredClone(entry.record);
  }

  update(purpose: ClientPurpose, requestId: string, execution: AdmissionExecution<JsonValue>): void {
    const entry = this.#entries.get(`${purpose}:${requestId.toLowerCase()}`);
    if (entry === undefined) throw new Error("请求尚未登记。");
    if (entry.record.status !== RequestStatus.Accepted && entry.record.status !== RequestStatus.Running) {
      if (canonicalJson({ ...execution }) === canonicalJson({
        status: entry.record.status, task_id: entry.record.task_id, result: entry.record.result, error: entry.record.error,
      })) return;
      throw new Error("请求终态不能替换。");
    }
    if (entry.record.status === RequestStatus.Running && execution.status === RequestStatus.Accepted) throw new Error("请求状态不能退回受理阶段。");
    entry.record = { ...entry.record, ...structuredClone(execution) };
  }
}
