import { createValidator } from "../../../contracts/src/validation.js";
import { Type } from "@sinclair/typebox";
import { PreflightIssueSchema, type PreflightIssue } from "../../../contracts/src/plan-preflight.js";
import type { PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { ApiError, JsonValue } from "../../../contracts/src/runtime.js";
import { nominalMlDisplay } from "../../../shared-service/src/domain/numeric.js";
import { ClientFailureCode, ClientResultKind, type ClientResult, type ClientWriteOutcome } from "../../../shared-service/src/infrastructure/client/http-client.js";

export interface RunReceipt {
  service_instance_id: string; request_id: string; task_id: string | null; request_registered: boolean | null; write_outcome: ClientWriteOutcome | null;
}
export class PlanningError extends Error {
  receipt?: RunReceipt;
  constructor(readonly code: string, readonly issues?: { path: string; code: string; message?: string }[], readonly missing?: string[], readonly conditions?: PreflightIssue[], message?: string) {
    super(message ?? code);
  }
}

export function planIssues(details: JsonValue) {
  return Array.isArray(details) ? details.flatMap(issue =>
    issue && typeof issue.path === "string" && typeof issue.code === "string" ? [{ path: issue.path, code: issue.code,
      ...(typeof issue.message === "string" && { message: issue.message }) }] : []) : [];
}

const validateConditions = createValidator(Type.Array(PreflightIssueSchema));
export function planningFailure(code: string, details: JsonValue, message?: string) {
  const fields = details && typeof details === "object" ? details : null;
  const checked = validateConditions(fields && "issues" in fields ? fields.issues : null);
  const raw = fields && "missing" in fields ? fields.missing : null;
  const missing = Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : undefined;
  return new PlanningError(code, planIssues(details), missing, checked.valid ? checked.value : undefined, message);
}

export function businessData<T>(result: ClientResult<{ data?: T; error?: Pick<ApiError, "code" | "details"> & { message?: string } }>): T {
  if (result.kind === ClientResultKind.Failure) throw new PlanningError(result.code);
  const { data, error } = result.value;
  if (data !== undefined && result.status < 400) return data;
  const details = error?.details ?? null;
  throw planningFailure(error?.code ?? ClientFailureCode.InvalidResponse, details, error?.message);
}

function ml(nl: string | bigint) {
  return nominalMlDisplay({ numerator: String(nl), denominator: "1" });
}

export function planningBudget(analysis: PlanAnalysis) {
  const water = analysis.liquid_actions.filter(item => item.action === ActionType.Water);
  return { ...(analysis.missing_clean_inlets?.length && { missing_clean_inlets: [...analysis.missing_clean_inlets] }), tubes: analysis.target_totals.map(tube => ({ tube: tube.tube_id, initial_ml: ml(tube.initial_nl),
    added_ml: ml(tube.planned_nl), maximum_ml: ml(tube.maximum_nl), capacity_ml: ml(tube.capacity_nl) })),
    ...(water.length > 0 && { water_to_tubes_ml: ml(water.reduce((total, item) => total + BigInt(item.requested_nl), 0n)) }) };
}
