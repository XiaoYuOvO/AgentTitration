export enum AdmissionStatus {
  Accepted = "accepted",
  Duplicate = "duplicate",
  Rejected = "rejected",
}
import { RequestStatus, type ApiError, type ClientPurpose, type JsonValue, type Principal, type RequestContext, type RequestRecord } from "../../../contracts/src/runtime.js";

export type AdmissionInput = Readonly<{
  context: RequestContext;
  operation: string;
  canonical_content: JsonValue;
  control_priority: boolean;
}>;
export type AdmissionExecution<T extends JsonValue> = Readonly<{
  status: RequestStatus;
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
  | Readonly<{ status: AdmissionStatus.Accepted | AdmissionStatus.Duplicate; record: RequestRecord<T> }>
  | Readonly<{ status: AdmissionStatus.Rejected; request_registered: false; error: ApiError }>;
export interface RequestAdmissionPort {
  available?(control: boolean): boolean;
  admit<T extends JsonValue>(input: AdmissionInput, callbacks: AdmissionCallbacks<T>, registration?: SerialCoordinator): Promise<AdmissionResult<T>>;
  get(purpose: ClientPurpose, request_id: string): RequestRecord | null;
  update(purpose: ClientPurpose, request_id: string, execution: AdmissionExecution<JsonValue>): void;
}
export interface SerialCoordinator {
  run<T>(operation: () => T | Promise<T>): Promise<T>;
}
