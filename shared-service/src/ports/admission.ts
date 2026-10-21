import type { ApiError, ClientPurpose, JsonValue, Principal, RequestContext, RequestRecord } from "../../../contracts/src/runtime.js";

export type AdmissionInput = Readonly<{
  context: RequestContext;
  operation: string;
  canonical_content: JsonValue;
  control_priority: boolean;
}>;
export type AdmissionExecution<T extends JsonValue> = Readonly<{
  status: "accepted" | "running" | "succeeded" | "failed" | "unknown";
  task_id: string | null;
  result: T | null;
  error: ApiError | null;
}>;
export type AdmissionCallbacks<T extends JsonValue> = Readonly<{
  validateCurrentIdentity: (principal: Principal) => ApiError | null;
  check: () => ApiError | null | Promise<ApiError | null>;
  execute: () => Promise<AdmissionExecution<T>>;
}>;
export type AdmissionResult<T extends JsonValue> =
  | Readonly<{ status: "accepted" | "duplicate"; record: RequestRecord<T> }>
  | Readonly<{ status: "rejected"; request_registered: false; error: ApiError }>;
export interface RequestAdmissionPort {
  admit<T extends JsonValue>(input: AdmissionInput, callbacks: AdmissionCallbacks<T>): Promise<AdmissionResult<T>>;
  get(purpose: ClientPurpose, request_id: string): RequestRecord | null;
  update(purpose: ClientPurpose, request_id: string, execution: AdmissionExecution<JsonValue>): void;
}
export interface SerialCoordinator {
  run<T>(operation: () => T | Promise<T>): Promise<T>;
}
