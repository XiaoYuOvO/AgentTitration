import type { PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import { ActionType } from "../../../contracts/src/plan.js";
import type { JsonValue } from "../../../contracts/src/runtime.js";
import { nominalMlDisplay } from "../../../shared-service/src/domain/numeric.js";
import { ClientFailureCode, ClientResultKind, type ClientResult } from "../../../shared-service/src/infrastructure/client/http-client.js";

export class PlanningError extends Error {
  constructor(readonly code: string, readonly issues?: { path: string; code: string }[], readonly missing?: string[]) { super(code); }
}

export function planIssues(details: JsonValue) {
  return Array.isArray(details) ? details.flatMap(issue =>
    issue && typeof issue.path === "string" && typeof issue.code === "string" ? [{ path: issue.path, code: issue.code }] : []) : [];
}

export function businessData<T>(result: ClientResult<{ data?: T; error?: { code: string; details: JsonValue } }>): T {
  if (result.kind === ClientResultKind.Failure) throw new PlanningError(result.code);
  const { data, error } = result.value;
  if (data !== undefined && result.status < 400) return data;
  const details = error?.details ?? null;
  const missing = details && typeof details === "object" && "missing" in details && Array.isArray(details.missing)
    ? details.missing.filter((item): item is string => typeof item === "string") : undefined;
  throw new PlanningError(error?.code ?? ClientFailureCode.InvalidResponse, planIssues(details), missing);
}

function ml(nl: string | bigint) {
  return nominalMlDisplay({ numerator: String(nl), denominator: "1" });
}

export function planningBudget(analysis: PlanAnalysis) {
  const water = analysis.liquid_actions.filter(item => item.action === ActionType.Water);
  return { tubes: analysis.target_totals.map(tube => ({ tube: tube.tube_id, initial_ml: ml(tube.initial_nl),
    added_ml: ml(tube.planned_nl), maximum_ml: ml(tube.maximum_nl), capacity_ml: ml(tube.capacity_nl) })),
    ...(water.length > 0 && { water_to_tubes_ml: ml(water.reduce((total, item) => total + BigInt(item.requested_nl), 0n)) }) };
}
