import type { Static } from "@sinclair/typebox";
import { catalogQueryPath } from "../../../contracts/src/lab-catalog-query.js";
import { visionListPath } from "../../../contracts/src/vision-project-query.js";
import { CameraDirectoryResponseSchema, CatalogResponseSchema, LabDataSchemaResponseSchema, LayoutResponseSchema, VisionCapabilitiesResponseSchema,
  VisionModelListResponseSchema, VisionModelResponseSchema, VisionProjectListResponseSchema, VisionProjectResponseSchema } from "../../../contracts/src/service-http.js";
import { HttpMethod, type ClientResult } from "../../../shared-service/src/infrastructure/client/http-client.js";
import type { ServiceConnection } from "../service-client.js";
import { LabQuerySection, type QueryLabDataSchema } from "./inputs.js";

type QueryResult = ClientResult<Static<typeof CatalogResponseSchema | typeof LabDataSchemaResponseSchema | typeof LayoutResponseSchema
  | typeof VisionCapabilitiesResponseSchema | typeof VisionModelListResponseSchema | typeof VisionModelResponseSchema
  | typeof VisionProjectListResponseSchema | typeof VisionProjectResponseSchema | typeof CameraDirectoryResponseSchema>>;
type LabDataInput = Static<typeof QueryLabDataSchema>;
type SectionInputs = { [S in LabQuerySection]: Extract<LabDataInput, { section: S }> };
export type SectionInput<S extends LabQuerySection> = { [K in S]: SectionInputs[K] & { section: K } }[S];
abstract class LabDataQueryHandler<S extends LabQuerySection> {
  abstract execute(client: ServiceConnection["client"], input: SectionInputs[S]): Promise<QueryResult>;
}
class CameraDirectoryHandler extends LabDataQueryHandler<LabQuerySection.Cameras> {
  override execute(client: ServiceConnection["client"]) {
    return client.request({ method: HttpMethod.Get, path: "/cameras", response_schema: CameraDirectoryResponseSchema, timeout_ms: 5000 });
  }
}
class VisionCapabilitiesHandler extends LabDataQueryHandler<LabQuerySection.VisionCapabilities> {
  override async execute(client: ServiceConnection["client"]) {
    return client.request({ method: HttpMethod.Get, path: "/vision/capabilities", response_schema: VisionCapabilitiesResponseSchema, timeout_ms: 10000 });
  }
}
class VisionProjectQueryHandler extends LabDataQueryHandler<LabQuerySection.VisionProjects> {
  override async execute(client: ServiceConnection["client"], input: Extract<LabDataInput, { section: LabQuerySection.VisionProjects }>): Promise<QueryResult> {
    if (!("vision_project_id" in input)) return client.request({ method: HttpMethod.Get, path: visionListPath("/vision/projects", input),
      response_schema: VisionProjectListResponseSchema, timeout_ms: 10000 });
    const path = `/vision/projects/${input.vision_project_id.toLowerCase()}/versions/${input.vision_project_version}`;
    return client.request({ method: HttpMethod.Get, path, response_schema: VisionProjectResponseSchema, timeout_ms: 10000 });
  }
}
class VisionModelQueryHandler extends LabDataQueryHandler<LabQuerySection.VisionModels> {
  override async execute(client: ServiceConnection["client"], input: Extract<LabDataInput, { section: LabQuerySection.VisionModels }>): Promise<QueryResult> {
    if ("model_id" in input) return client.request({ method: HttpMethod.Get, path: `/vision/models/${input.model_id.toLowerCase()}`,
      response_schema: VisionModelResponseSchema, timeout_ms: 10000 });
    return client.request({ method: HttpMethod.Get, path: visionListPath("/vision/models", input),
      response_schema: VisionModelListResponseSchema, timeout_ms: 10000 });
  }
}
type CatalogSection = LabQuerySection.Drugs | LabQuerySection.Batches | LabQuerySection.Sources | LabQuerySection.Inventory;
class CatalogQueryHandler extends LabDataQueryHandler<CatalogSection> {
  override async execute(client: ServiceConnection["client"], input: SectionInputs[CatalogSection]): Promise<QueryResult> {
    return client.request({ method: HttpMethod.Get, path: catalogQueryPath(input.section, input),
      response_schema: CatalogResponseSchema, timeout_ms: 10000 });
  }
}
class LabLayoutQueryHandler extends LabDataQueryHandler<LabQuerySection.Layout> {
  override async execute(client: ServiceConnection["client"], input: SectionInputs[LabQuerySection.Layout]): Promise<QueryResult> {
    return client.request({ method: HttpMethod.Get, path: catalogQueryPath(input.section, input),
      response_schema: LayoutResponseSchema, timeout_ms: 10000 });
  }
}
class FieldSchemaQueryHandler extends LabDataQueryHandler<LabQuerySection.Schemas> {
  override async execute(client: ServiceConnection["client"], input: SectionInputs[LabQuerySection.Schemas]): Promise<QueryResult> {
    return client.request({ method: HttpMethod.Get, path: "/lab-data/schema?" + new URLSearchParams({ name: input.name }),
      response_schema: LabDataSchemaResponseSchema, timeout_ms: 10000 });
  }
}

export class LabDataQuery {
  private readonly catalog = new CatalogQueryHandler();
  private readonly sections: { readonly [S in LabQuerySection]: LabDataQueryHandler<S> } = {
    [LabQuerySection.Cameras]: new CameraDirectoryHandler(),
    [LabQuerySection.VisionCapabilities]: new VisionCapabilitiesHandler(),
    [LabQuerySection.VisionProjects]: new VisionProjectQueryHandler(), [LabQuerySection.VisionModels]: new VisionModelQueryHandler(),
    [LabQuerySection.Layout]: new LabLayoutQueryHandler(),
    [LabQuerySection.Inventory]: this.catalog, [LabQuerySection.Drugs]: this.catalog, [LabQuerySection.Batches]: this.catalog, [LabQuerySection.Sources]: this.catalog,
    [LabQuerySection.Schemas]: new FieldSchemaQueryHandler(),
  };

  execute<S extends LabQuerySection>(client: ServiceConnection["client"], input: SectionInput<S>) {
    const section: S = input.section;
    return this.sections[section].execute(client, input);
  }
}
