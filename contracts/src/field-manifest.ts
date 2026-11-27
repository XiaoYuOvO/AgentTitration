import { Type } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, Uuid } from "./common.js";
import { FieldHandoverSchema } from "./field-handover.js";
import { LayoutSchema } from "./layout.js";
import { SourceCatalogSchema } from "./runtime-initialization.js";
import { ServiceConfigSchema } from "./service-config.js";
import { SimulationSnapshotSchema } from "./simulation-snapshot.js";

export const FieldManifestSchema = Type.Object({
  config: ServiceConfigSchema, layout: LayoutSchema, catalog: SourceCatalogSchema, snapshot: SimulationSnapshotSchema.anyOf[1],
  evidence_id: Uuid, remaining_nl: Type.Record(Uuid, Type.Union([NonNegativeDecimalInteger, Type.Null()])), handover: Type.Optional(FieldHandoverSchema),
}, { additionalProperties: false });
