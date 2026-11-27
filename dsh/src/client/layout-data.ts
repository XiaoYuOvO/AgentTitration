import { readBatches, readDrugs } from "./catalog-pages.js";
import { LayoutPageSchema } from "../../../contracts/src/layout-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import { checkCatalog } from "./catalog-validation.js";
import { responseBody, type PanelProps } from "./response.js";

async function page({ lab, t }: PanelProps, cursor?: string) {
  const body = responseBody(await lab.query({ section: LabQuerySection.Layout, ...(cursor && { cursor }) }), t);
  if (!checkCatalog(LayoutPageSchema, body.data) || body.data.task_id !== null) throw new Error(t("invalid"));
  return { instance: body.service_instance_id, data: body.data };
}

export async function readLayout(props: PanelProps, signal?: AbortSignal) {
  const { data, instance } = await page(props);
  const sources = [...data.sources];
  const layout = { ...data.layout, targets: [...data.layout.targets], camera_positions: [...data.layout.camera_positions], waste_positions: [...data.layout.waste_positions] };
  let cursor = data.next_cursor;
  const visited = new Set<string>();
  while (cursor) {
    signal?.throwIfAborted();
    if (visited.has(cursor)) throw new Error(props.t("invalid"));
    visited.add(cursor);
    const next = await page(props, cursor);
    if (next.instance !== instance) throw new Error(props.t("instanceChanged"));
    const geometry = next.data.layout;
    if (geometry.layout_id.toLowerCase() !== layout.layout_id.toLowerCase() || geometry.version !== layout.version) throw new Error(props.t("layoutChanged"));
    sources.push(...next.data.sources);
    layout.targets.push(...geometry.targets);
    layout.camera_positions.push(...geometry.camera_positions);
    layout.waste_positions.push(...geometry.waste_positions);
    cursor = next.data.next_cursor;
  }
  async function collect<T>(read: (cursor?: string) => Promise<{ instance: string; page: { items: T[]; next_cursor: string | null } }>) {
    const items: T[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      signal?.throwIfAborted();
      const result = await read(cursor);
      if (result.instance !== instance) throw new Error(props.t("instanceChanged"));
      items.push(...result.page.items);
      cursor = result.page.next_cursor ?? undefined;
      if (cursor && seen.has(cursor)) throw new Error(props.t("invalid"));
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }
  const [drugs, batches] = await Promise.all([collect(cursor => readDrugs(props.lab, cursor, props.t)),
    collect(cursor => readBatches(props.lab, cursor, props.t))]);
  const names = new Map(drugs.map(row => [row.drug_id.toLowerCase(), row.name]));
  const batchNames = new Map(batches.map(row => [row.batch_id.toLowerCase(), names.get(row.drug_id.toLowerCase()) ?? props.t("unknown")]));
  const sourceNames = new Map(sources.map(row => [row.source_id.toLowerCase(), row.batch_id ? batchNames.get(row.batch_id.toLowerCase()) ?? props.t("unknown") : props.t("fixedWater")]));
  return { layout, sources, instance, batches, batchNames, sourceNames, wasteIds: new Set(data.required_waste_ids.map(id => id.toLowerCase())) };
}

export type LayoutData = Awaited<ReturnType<typeof readLayout>>;
