import type { PanelResult } from "agent-titration/panel-types";
import type { RemoteResult, TypertClientRemote } from "@deepseek-ai/dsh-typert-protocol";
import { Value } from "@sinclair/typebox/value";
import { JsonValueSchema, RequestStatus } from "../../../contracts/src/runtime.js";
import { RequestRecordSchema } from "../../../contracts/src/service-requests.js";
import type { Translate } from "./locale.js";
import { connectionRemedy } from "../connection-remedy.js";

export type LabRemote = TypertClientRemote["labData"];
type Body = NonNullable<PanelResult["value"]["value"]>;
type ReadBody = Omit<Body, "data" | "error"> & { data?: unknown; error?: Omit<NonNullable<Body["error"]>, "details"> & { details: unknown } };
type ReadValue = Omit<PanelResult["value"], "value"> & { value?: ReadBody };
export type PanelProps = { lab: LabRemote; t: Translate };

function describeFailure(value: ReadValue, t: Translate) {
  const issue = value.value?.error;
  if (issue) return [value.status, issue.code, issue.message, issue.details && JSON.stringify(issue.details)].filter(Boolean).join(" · ");
  const remedy = connectionRemedy(value.error?.code ?? value.code);
  if (remedy) return [value.status, value.error?.code ?? value.code, t(remedy)].filter(Boolean).join(" · ");
  if (!value.error) return [value.status, value.code].filter(Boolean).join(" · ") || t("unavailable");
  const fields = value.error.issues?.map(item => [item.path, item.message].join(" ")) ?? [];
  return [value.error.code, ...fields].join(" · ");
}

export function responseBody(reply: RemoteResult<{ ok: boolean; value: ReadValue }>, t: Translate) {
  if (!reply.ok) throw new Error(reply.error.message);
  const { ok, value } = reply.value;
  if (!ok) {
    const request = value.value?.request_id ?? value.request_id ?? value.correlation?.request_id;
    throw new Error([describeFailure(value, t), request, value.write_outcome].filter(Boolean).join(" · "));
  }
  if (!value.value) throw new Error(t("invalid"));
  return { ...value.value, service_instance_id: value.value.service_instance_id.toLowerCase() };
}


export function confirmedRecord(body: ReturnType<typeof responseBody>, instance: string, requestId: string, t: Translate) {
  if (body.service_instance_id !== instance.toLowerCase()) throw new Error(t("instanceChanged"));
  const record = body.data;
  if (!Value.Check(RequestRecordSchema, [JsonValueSchema], record) || record.request_id.toLowerCase() !== requestId.toLowerCase()) throw new Error(t("invalid"));
  if (record.status !== RequestStatus.Succeeded) {
    throw new Error([record.status, record.error?.code, record.error?.message, record.request_id].filter(Boolean).join(" · "));
  }
  return record;
}
