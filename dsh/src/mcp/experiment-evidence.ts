import { Type, type Static } from "@sinclair/typebox";
import { TaskLogsGetInputSchema } from "../../../contracts/src/task-log.js";
import { TaskLogsResponseSchema, VisionResultsResponseSchema, VisionArtifactListResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { ServiceConnection } from "../service-client.js";
import { businessData } from "../plans/planning-view.js";

enum Evidence { Logs = "logs", VisionResults = "vision_results", Artifacts = "artifacts" }
export const EvidenceSchema = Type.Object({ ...TaskLogsGetInputSchema.properties, detail: Type.Enum(Evidence) }, { additionalProperties: false });
const readers = {
  [Evidence.Logs]: async ({ client }: ServiceConnection, path: string, query: string) => {
    const page = businessData(await client.request({ method: HttpMethod.Get, path: path + "/logs" + query, response_schema: TaskLogsResponseSchema, timeout_ms: 10000 }));
    return { ...page, items: page.items.map(row => ({ event: row.event_type, time: row.recorded_at, event_id: row.event_id })) };
  },
  [Evidence.VisionResults]: async ({ client }: ServiceConnection, path: string, query: string) => {
    const page = businessData(await client.request({ method: HttpMethod.Get, path: path + "/vision-results" + query, response_schema: VisionResultsResponseSchema, timeout_ms: 10000 }));
    return { ...page, items: page.items.map(row => ({ action_id: row.action_id, event_id: row.event_id, time: row.recorded_at, result: row.result,
      metering: { cumulative_steps: row.metering.cumulative_steps, endpoint_steps: row.metering.endpoint_steps,
        reference_nl: row.metering.reference_nl, reference_steps: row.metering.reference_steps } })) };
  },
  [Evidence.Artifacts]: async ({ client }: ServiceConnection, path: string, query: string) => {
    const page = businessData(await client.request({ method: HttpMethod.Get, path: path + "/artifacts" + query, response_schema: VisionArtifactListResponseSchema, timeout_ms: 10000 }));
    return { ...page, items: page.items.map(row => ({ artifact_id: row.artifact_id, action_id: row.action_id, kind: row.kind, status: row.status, size_bytes: row.size_bytes })) };
  },
} satisfies Record<Evidence, (connection: ServiceConnection, path: string, query: string) => Promise<object>>;
export function readEvidence(connection: ServiceConnection, { task_id, detail, limit, cursor }: Static<typeof EvidenceSchema>) {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set("limit", String(limit));
  if (cursor) params.set("cursor", cursor);
  return readers[detail](connection, "/tasks/" + task_id.toLowerCase(), params.size ? "?" + params : "");
}
