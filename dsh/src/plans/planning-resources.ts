import { Type, type Static } from "@sinclair/typebox";
import { ActionType } from "../../../contracts/src/plan.js";
import { ApiErrorCode } from "../../../contracts/src/runtime.js";
import { LabDataSchemaName } from "../../../contracts/src/lab-data.js";
import { catalogQueryPath, type CatalogSection } from "../../../contracts/src/lab-catalog-query.js";
import { PageCursorSchema, type LayoutPage } from "../../../contracts/src/layout-query.js";
import { SourceContainerKind, type SourceContainer } from "../../../contracts/src/sources.js";
import { CatalogResponseSchema, LayoutResponseSchema, ServiceResponseSchema, VisionProjectListResponseSchema } from "../../../contracts/src/service-http.js";
import { visionListPath } from "../../../contracts/src/vision-project-query.js";
import { ClientFailureCode, HttpMethod } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { ServiceConnection } from "../service-client.js";
import { businessData, PlanningError } from "./planning-view.js";

export const PlanningResourcesSchema = Type.Object({
  actions: Type.Array(Type.Enum(ActionType), { minItems: 1, uniqueItems: true, description: "本实验拟用的动作。" }),
  layout_cursor: Type.Optional(PageCursorSchema), project_cursor: Type.Optional(PageCursorSchema),
}, { additionalProperties: false });
enum Need { Tubes = "tubes", Reagents = "reagents", Water = "water", Wash = "wash", Uv = "uv", Projects = "projects" }
const needed: Record<ActionType, readonly Need[]> = {
  [ActionType.Add]: [Need.Tubes, Need.Reagents, Need.Wash], [ActionType.Dropwise]: [Need.Tubes, Need.Reagents, Need.Wash],
  [ActionType.Titrate]: [Need.Tubes, Need.Reagents, Need.Wash, Need.Projects], [ActionType.Water]: [Need.Tubes, Need.Water],
  [ActionType.Clean]: [Need.Wash], [ActionType.Uv]: [Need.Uv], [ActionType.Shake]: [], [ActionType.Wait]: [], [ActionType.Start]: [],
};

type ResourceSchema = typeof CatalogResponseSchema | typeof LayoutResponseSchema | typeof ServiceResponseSchema | typeof VisionProjectListResponseSchema;
type FixedBinding = keyof LayoutPage["layout"]["fixed_source_bindings"];
type GridSource = Extract<SourceContainer, { kind: SourceContainerKind.Grid }>;
export class PlanningResources {
  constructor(private readonly connection: ServiceConnection) {}

  private read<S extends ResourceSchema>(path: string, schema: S) {
    return this.connection.client.request({ method: HttpMethod.Get, path, response_schema: schema, timeout_ms: 10000 });
  }
  private async layout(path: string, cursor?: string) {
    return businessData(await this.read(visionListPath(path, cursor ? { cursor } : {}), LayoutResponseSchema));
  }
  private async row(section: CatalogSection, id: string) {
    try {
      const page = businessData(await this.read(catalogQueryPath(section, { id }), CatalogResponseSchema));
      if (page.section !== section) throw new PlanningError(ClientFailureCode.InvalidResponse);
      return page;
    } catch (error) {
      if (error instanceof PlanningError && error.code === ApiErrorCode.NotFound) return undefined;
      throw error;
    }
  }
  private async stock(id: string) {
    const page = await this.row(LabDataSchemaName.Inventory, id);
    const row = page?.section === LabDataSchemaName.Inventory ? page.items[0] : undefined;
    if (!row) return { recorded: false };
    return { recorded: true, knowledge: row.knowledge, remaining_ml: row.remaining_ml, reserved_ml: row.reserved_ml, basis: row.basis };
  }
  private async reagent(source: GridSource, layout: LayoutPage["layout"]) {
    const batches = await this.row(LabDataSchemaName.Batches, source.batch_id);
    const batch = batches?.section === LabDataSchemaName.Batches ? batches.items[0] : undefined;
    const drugs = batch ? await this.row(LabDataSchemaName.Drugs, batch.drug_id) : undefined;
    const drug = drugs?.section === LabDataSchemaName.Drugs ? drugs.items[0] : undefined;
    const surface = layout.fixture_use?.liquids.find(item => item.source_id.toLowerCase() === source.source_id.toLowerCase()
      && item.x === source.grid.x && item.y === source.grid.y);
    return { grid: source.grid, registered_surface_mm: surface?.surface_mm ?? null, batch: source.batch_id, name: drug?.name ?? null,
      concentration: batch?.concentration ?? null, field_stock: await this.reagentStock(source) };
  }
  private async reagentStock(source: GridSource) {
    const sources = await this.row(LabDataSchemaName.Sources, source.source_id);
    const field = sources?.section === LabDataSchemaName.Sources ? sources.items[0] : undefined;
    return field?.active && field.batch_id === source.batch_id ? this.stock(source.source_id) : null;
  }
  private async fixed(path: string, first: LayoutPage, binding: FixedBinding) {
    const id = first.layout.fixed_source_bindings[binding];
    if (id === null) return { id, active: false as const };
    let page = first;
    for (;;) {
      const match = page.sources.find(source => source.source_id === id);
      if (match) return { id, active: match.kind === SourceContainerKind.Fixed && match.active };
      if (!page.next_cursor) return { id, active: false };
      page = await this.layout(path, page.next_cursor);
    }
  }
  private async supply(execution: LayoutPage, field: LayoutPage, binding: FixedBinding) {
    const [selected, onsite] = await Promise.all([
      this.fixed("/layout", execution, binding), this.fixed("/lab-data/layout", field, binding),
    ]);
    return { configured_for_plan: selected.active, configured_on_site: onsite.active,
      field_stock: onsite.active && onsite.id !== null ? await this.stock(onsite.id) : null };
  }
  async query(input: Static<typeof PlanningResourcesSchema>) {
    const service = businessData(await this.read("/service", ServiceResponseSchema));
    const canUse = service.capabilities.supported_actions;
    const facts = { mode: service.device_mode, preview_available: service.capabilities.plan_preview,
      supported_actions: input.actions.filter(action => canUse.includes(action)), unsupported_actions: input.actions.filter(action => !canUse.includes(action)) };
    const needs = new Set((facts.preview_available ? input.actions : facts.supported_actions).flatMap(action => needed[action]));
    if (!needs.size) return facts;
    const page = await this.layout("/layout", input.layout_cursor);
    const grid = page.sources.filter((s): s is GridSource => s.kind === SourceContainerKind.Grid && s.active);
    return { ...facts,
      ...(needs.has(Need.Tubes) && { planning_tubes: page.layout.targets.map(t => ({ tube: t.tube_id, capacity_ml: t.capacity_ml })) }),
      ...(needs.has(Need.Reagents) && { reagents: await Promise.all(grid.map(source => this.reagent(source, page.layout))) }),
      ...(page.next_cursor && { next_layout_cursor: page.next_cursor }),
      ...await this.supplies(needs, page, input.layout_cursor),
      ...(needs.has(Need.Projects) && await this.projects(input.project_cursor)) };
  }
  private async supplies(needs: Set<Need>, page: LayoutPage, cursor?: string) {
    if (![Need.Water, Need.Wash, Need.Uv].some(need => needs.has(need))) return {};
    const [first, field] = await Promise.all([cursor ? this.layout("/layout") : page, this.layout("/lab-data/layout")]);
    return {
      ...(needs.has(Need.Water) && { water: await this.supply(first, field, "syringe_clean") }),
      ...(needs.has(Need.Uv) && { uv_supply: await this.supply(first, field, "uv_pump") }),
      ...(needs.has(Need.Wash) && { wash: await this.supply(first, field, "syringe_clean"), rinse: await this.supply(first, field, "water_pump") }),
    };
  }
  private async projects(cursor?: string) {
    const page = businessData(await this.read(visionListPath("/vision/projects", cursor ? { cursor } : {}), VisionProjectListResponseSchema));
    return { projects: page.items.map(p => ({ name: p.name, vision_project_id: p.vision_project_id,
      vision_project_version: p.vision_project_version, end_points: p.end_point_count })), next_project_cursor: page.next_cursor };
  }
}
