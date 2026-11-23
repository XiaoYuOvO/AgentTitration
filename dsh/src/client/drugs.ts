import type { PanelResult } from "agent-titration/panel-types";
import type { TypertClientRemote } from "@deepseek-ai/dsh-typert-protocol";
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
  return [value.status, issue?.code ?? value.error?.code ?? value.code, issue?.message].filter(Boolean).join(" · ") || t("unavailable");
}

export async function readDrugs(lab: LabRemote, cursor: string | undefined, t: Translate): Promise<DrugPage> {
  const reply = await lab.query({ section: LabQuerySection.Drugs, limit: 50, ...(cursor && { cursor }) });
  if (!reply.ok) throw new Error(reply.error.message);
  const { ok, value } = reply.value;
  if (!ok) throw new Error(describeFailure(value, t));
  const data = value.value?.data;
  if (!Value.Check(drugPage, data)) throw new Error(t("invalid"));
  return data;
}
