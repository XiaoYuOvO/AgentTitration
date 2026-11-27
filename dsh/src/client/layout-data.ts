import { readBatches, readDrugs } from "./catalog-pages.js";
import { LayoutPageSchema } from "../../../contracts/src/layout-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import { RunQueryKind } from "../plans/run-operation-inputs.js";
import { checkCatalog } from "./catalog-validation.js";
import { responseBody, type PanelProps } from "./response.js";
import { catalogNames } from "./catalog-names.js";

async function page({ lab, t }: PanelProps, execution: boolean, signal?: AbortSignal, cursor?: string) {
  const paging = cursor ? { cursor } : {};
  const reply = execution ? await lab.runOperationQuery({ kind: RunQueryKind.PlanningLayout, ...paging }, signal)
    : await lab.query({ section: LabQuerySection.Layout, ...paging });
  const body = responseBody(reply, t);
  if (!checkCatalog(LayoutPageSchema, body.data) || body.data.task_id !== null) throw new Error(t("invalid"));
  return { instance: body.service_instance_id, data: body.data };
}

export async function readLayoutGeometry(props: PanelProps, execution: boolean, signal?: AbortSignal) {
  const { data, instance } = await page(props, execution, signal);
  const sources = [...data.sources];
  const layout = { ...data.layout, targets: [...data.layout.targets], camera_positions: [...data.layout.camera_positions], waste_positions: [...data.layout.waste_positions] };
  let cursor = data.next_cursor;
  const visited = new Set<string>();
  while (cursor) {
    signal?.throwIfAborted();
    if (visited.has(cursor)) throw new Error(props.t("invalid"));
    visited.add(cursor);
    const next = await page(props, execution, signal, cursor);
    if (next.instance !== instance) throw new Error(props.t("instanceChanged"));
    const geometry = next.data.layout;
    if (geometry.layout_id.toLowerCase() !== layout.layout_id.toLowerCase() || geometry.version !== layout.version) throw new Error(props.t("layoutChanged"));
    sources.push(...next.data.sources);
    layout.targets.push(...geometry.targets);
    layout.camera_positions.push(...geometry.camera_positions);
    layout.waste_positions.push(...geometry.waste_positions);
    cursor = next.data.next_cursor;
  }
  return { layout, sources, instance, wasteIds: new Set(data.required_waste_ids.map(id => id.toLowerCase())) };
}

export async function collectCatalogPages<T>(props: PanelProps, instance: string, signal: AbortSignal | undefined,
  read: (cursor?: string) => Promise<{ instance: string; page: { items: T[]; next_cursor: string | null } }>) {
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
export async function nameLayout(props: PanelProps, geometry: Awaited<ReturnType<typeof readLayoutGeometry>>, signal?: AbortSignal) {
  const [drugs, batches] = await Promise.all([
    collectCatalogPages(props, geometry.instance, signal, cursor => readDrugs(props.lab, cursor, props.t)),
    collectCatalogPages(props, geometry.instance, signal, cursor => readBatches(props.lab, cursor, props.t)),
  ]);
  return { ...geometry, batches, ...catalogNames(drugs, batches, geometry.sources, geometry.layout, props.t) };
}
export async function readLayout(props: PanelProps, signal?: AbortSignal) {
  return nameLayout(props, await readLayoutGeometry(props, false, signal), signal);
}

export type LayoutData = Awaited<ReturnType<typeof readLayout>>;
