import { type PlanAnalysis } from "../../../contracts/src/plan-analysis.js";
import { planningBudget } from "./planning-view.js";
import { type Plan } from "../../../contracts/src/plan.js";
import { PlanPreviewResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import { httpResult, withService, type Connect, type ServiceConnection } from "../service-client.js";
import { DshClientCode, DshClientError } from "../service-client-error.js";
import { PlanLibrary } from "./library.js";
import type { QueryPlans, SavePlan } from "./inputs.js";

export function previewPlan({ client }: ServiceConnection, { move_list, initial_volumes_ml = {} }: Plan) {
  return client.request({ method: HttpMethod.Post, path: "/plans/preview", body: { move_list, initial_volumes_ml },
    response_schema: PlanPreviewResponseSchema, timeout_ms: 10000 });
}

export class PlanApplication {
  constructor(private readonly connect: Connect, private readonly directory?: string) {}
  private library() {
    if (!this.directory) throw new DshClientError(DshClientCode.ClientError);
    return new PlanLibrary(this.directory);
  }
  preview(plan: Plan) {
    return withService(this.connect, null, async connection => httpResult(await previewPlan(connection, plan)));
  }
  save(input: SavePlan, signal?: AbortSignal) {
    return this.saveProjected(input, signal, ({ liquid_actions, target_totals }) => ({
      target_totals, sources: liquid_actions.map(({ action_index, source_id, batch_id }) => ({ action_index, source_id, batch_id })),
    }));
  }
  saveForPlanning(input: SavePlan, signal: AbortSignal) {
    return this.saveProjected(input, signal, analysis => ({ ...planningBudget(analysis), execution_submitted: false }));
  }
  private saveProjected<T extends object>(input: SavePlan, signal: AbortSignal | undefined, project: (analysis: PlanAnalysis) => T) {
    return withService(this.connect, null, async connection => {
      const result = await previewPlan(connection, input);
      if (!("value" in result) || !result.value.data || result.status >= 400) return { ok: false, value: result };
      if (signal?.aborted) throw new DshClientError(DshClientCode.Cancelled);
      const budget = project(result.value.data);
      const data = { ...this.library().save(input), ...budget };
      return { ok: true, value: { value: { service_instance_id: connection.service_instance_id, data } } };
    });
  }
  query(input: QueryPlans) {
    return withService(this.connect, null, async connection => ({ ok: true, value: { value: {
      service_instance_id: connection.service_instance_id, data: this.library().query(input) } } }));
  }
}
