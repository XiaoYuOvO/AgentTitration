import { Type } from "@sinclair/typebox";
import { Uuid } from "../../../contracts/src/common.js";
import { VisionProjectGetInputSchema } from "../../../contracts/src/vision-project.js";
import { LabEditMode } from "../../../contracts/src/lab-data-import.js";
import { LabExportInputSchema } from "../../../contracts/src/lab-data-export.js";
import { LabChangesInputSchema } from "../../../contracts/src/lab-data-changes.js";
import { LabDataSchemaQuerySchema } from "../../../contracts/src/lab-data.js";
import { PageInputSchema } from "../../../contracts/src/layout-query.js";
import { VisionModelGetInputSchema, VisionModelListInputSchema } from "../../../contracts/src/vision-model-query.js";

export enum LabQuerySection {
  Cameras = "cameras",
  VisionCapabilities = "vision_capabilities", VisionProjects = "vision_projects", VisionModels = "vision_models", Schemas = "schemas", Drugs = "drugs", Batches = "batches", Sources = "sources", Inventory = "inventory", Layout = "layout",
}
const editPreview = Type.Object({ mode: Type.Optional(Type.Literal(LabEditMode.Preview)),
  ...LabChangesInputSchema.properties }, { additionalProperties: false });
const editCommit = Type.Object({ mode: Type.Literal(LabEditMode.Commit), service_instance_id: Uuid, request_id: Type.Optional(Uuid),
  ...LabChangesInputSchema.properties }, { additionalProperties: false });
export const ExportLabDataSchema = Type.Object({ ...LabExportInputSchema.properties, output_path: Type.String({ minLength: 1 }),
  service_instance_id: Uuid, request_id: Type.Optional(Uuid) }, { additionalProperties: false });
export const EditLabDataSchema = Object.assign(Type.Union([editPreview, editCommit], { additionalProperties: false,
  properties: { ...LabChangesInputSchema.properties, mode: Type.Optional(Type.Enum(LabEditMode)),
    service_instance_id: Type.Optional(Uuid), request_id: Type.Optional(Uuid) } }), { type: editPreview.type });

const capabilitiesQuery = Type.Object({ section: Type.Literal(LabQuerySection.VisionCapabilities) }, { additionalProperties: false });
const camerasQuery = Type.Object({ section: Type.Literal(LabQuerySection.Cameras) }, { additionalProperties: false });
const fieldQuery = Type.Object({ section: Type.Literal(LabQuerySection.Schemas), ...LabDataSchemaQuerySchema.properties }, { additionalProperties: false });
const projectQuery = Type.Object({ section: Type.Literal(LabQuerySection.VisionProjects),
  ...VisionProjectGetInputSchema.properties }, { additionalProperties: false });
const projectList = Type.Object({ section: Type.Literal(LabQuerySection.VisionProjects), ...PageInputSchema.properties }, { additionalProperties: false });
const modelGet = Type.Object({ section: Type.Literal(LabQuerySection.VisionModels),
  ...VisionModelGetInputSchema.properties }, { additionalProperties: false });
const modelList = Type.Object({ section: Type.Literal(LabQuerySection.VisionModels),
  ...VisionModelListInputSchema.properties }, { additionalProperties: false });
function catalogQueries<S extends LabQuerySection>(section: S) {
  return [Type.Object({ section: Type.Literal(section), id: Uuid }, { additionalProperties: false }),
    Type.Object({ section: Type.Literal(section), ...PageInputSchema.properties }, { additionalProperties: false })] as const;
}
export const QueryLabDataSchema = Object.assign(Type.Union([projectQuery, projectList, capabilitiesQuery, camerasQuery, modelGet, modelList, fieldQuery,
  ...catalogQueries(LabQuerySection.Drugs), ...catalogQueries(LabQuerySection.Batches), ...catalogQueries(LabQuerySection.Sources),
  ...catalogQueries(LabQuerySection.Inventory), Type.Object({ section: Type.Literal(LabQuerySection.Layout),
    ...PageInputSchema.properties }, { additionalProperties: false })], {
  additionalProperties: false, properties: { section: Type.Enum(LabQuerySection), name: Type.Optional(fieldQuery.properties.name),
    id: Type.Optional(Uuid),
    vision_project_id: Type.Optional(VisionProjectGetInputSchema.properties.vision_project_id),
    vision_project_version: Type.Optional(VisionProjectGetInputSchema.properties.vision_project_version),
    model_id: Type.Optional(VisionModelGetInputSchema.properties.model_id), ...VisionModelListInputSchema.properties },
}), { type: projectQuery.type });
