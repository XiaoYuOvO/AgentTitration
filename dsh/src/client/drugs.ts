import type { PanelResult } from "agent-titration/panel-types";
import type { RemoteResult, TypertClientRemote } from "@deepseek-ai/dsh-typert-protocol";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";
import { CatalogPageSchema } from "../../../contracts/src/lab-catalog-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import type { Translate } from "./locale.js";

const drugPage = CatalogPageSchema.anyOf[0];
export type DrugPage = Static<typeof drugPage>;
export type LabRemote = TypertClientRemote["labData"];

function describeFailure(value: PanelResult["value"], t: Translate) {
  const issue = value.value?.error;
  if (issue) return [value.status, issue.code, issue.message, issue.details && JSON.stringify(issue.details)].filter(Boolean).join(" · ");
  if (!value.error) return [value.status, value.code].filter(Boolean).join(" · ") || t("unavailable");
  const fields = value.error.issues?.map(item => [item.path, item.message].join(" ")) ?? [];
  return [value.error.code, ...fields].join(" · ");
}

export function responseBody(reply: RemoteResult<PanelResult>, t: Translate) {
  if (!reply.ok) throw new Error(reply.error.message);
  const { ok, value } = reply.value;
  if (!ok) throw new Error(describeFailure(value, t));
  if (!value.value) throw new Error(t("invalid"));
  return value.value;
}

export async function readDrugs(lab: LabRemote, cursor: string | undefined, t: Translate) {
  const body = responseBody(await lab.query({ section: LabQuerySection.Drugs, limit: 50, ...(cursor && { cursor }) }), t);
  const data = body.data;
  if (!Value.Check(drugPage, data)) throw new Error(t("invalid"));
  return { page: data, instance: body.service_instance_id };
}
