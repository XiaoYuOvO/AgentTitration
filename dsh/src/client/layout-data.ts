import { LayoutPageSchema } from "../../../contracts/src/layout-query.js";
import { LabQuerySection } from "../lab-data/inputs.js";
import { checkCatalog } from "./catalog-validation.js";
import { responseBody, type PanelProps } from "./response.js";

async function page({ lab, t }: PanelProps, cursor?: string) {
  const body = responseBody(await lab.query({ section: LabQuerySection.Layout, ...(cursor && { cursor }) }), t);
  if (!checkCatalog(LayoutPageSchema, body.data) || body.data.task_id !== null) throw new Error(t("invalid"));
  return { instance: body.service_instance_id, data: body.data };
}

export async function readLayout(props: PanelProps, signal: AbortSignal) {
  const { data, instance } = await page(props);
  const sources = [...data.sources];
  const layout = { ...data.layout, targets: [...data.layout.targets], camera_positions: [...data.layout.camera_positions], waste_positions: [...data.layout.waste_positions] };
  let cursor = data.next_cursor;
  const visited = new Set<string>();
  while (cursor) {
    signal.throwIfAborted();
    if (visited.has(cursor)) throw new Error(props.t("invalid"));
    visited.add(cursor);
    const next = await page(props, cursor);
    if (next.instance !== instance) throw new Error(props.t("instanceChanged"));
    const geometry = next.data.layout;
    if (geometry.layout_id !== layout.layout_id || geometry.version !== layout.version) throw new Error(props.t("layoutChanged"));
    sources.push(...next.data.sources);
    layout.targets.push(...geometry.targets);
    layout.camera_positions.push(...geometry.camera_positions);
    layout.waste_positions.push(...geometry.waste_positions);
    cursor = next.data.next_cursor;
  }
  return { layout, sources, instance };
}

export type LayoutData = Awaited<ReturnType<typeof readLayout>>;
