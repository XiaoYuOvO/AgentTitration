import { responseBody, type LabRemote } from "./response.js";
import { Value } from "@sinclair/typebox/value";
import type { Static } from "@sinclair/typebox";
import { CatalogPageSchema } from "../../../contracts/src/lab-catalog-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import type { Translate } from "./locale.js";

const drugPage = CatalogPageSchema.anyOf[0];
export type DrugPage = Static<typeof drugPage>;


export async function readDrugs(lab: LabRemote, cursor: string | undefined, t: Translate) {
  const body = responseBody(await lab.query({ section: LabQuerySection.Drugs, limit: 50, ...(cursor && { cursor }) }), t);
  const data = body.data;
  if (!Value.Check(drugPage, data)) throw new Error(t("invalid"));
  return { page: data, instance: body.service_instance_id };
}
