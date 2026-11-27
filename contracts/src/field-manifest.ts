import { Type } from "@sinclair/typebox";
import { NonNegativeDecimalInteger, Uuid } from "./common.js";
import { FieldHandoverSchema } from "./field-handover.js";
import { NonNegativeRationalSchema } from "./inventory.js";
import { CalibrationAxesSchema, CalibrationGeometrySchema } from "./workbench-calibration.js";
import { LayoutSchema } from "./layout.js";
import { SourceCatalogSchema } from "./runtime-initialization.js";
import { ServiceConfigSchema } from "./service-config.js";
import { SimulationSnapshotSchema } from "./simulation-snapshot.js";

export const FieldCalibrationRecordsSchema = Type.Object({ axes: CalibrationAxesSchema, geometry: CalibrationGeometrySchema }, { additionalProperties: false });
export const FieldManifestSchema = Type.Object({
  config: ServiceConfigSchema, layout: LayoutSchema, catalog: SourceCatalogSchema, snapshot: SimulationSnapshotSchema.anyOf[1],
  evidence_id: Uuid, remaining_nl: Type.Record(Uuid, Type.Union([NonNegativeDecimalInteger, NonNegativeRationalSchema, Type.Null()])),
  calibration_records: Type.Optional(FieldCalibrationRecordsSchema), handover: Type.Optional(FieldHandoverSchema),
}, { additionalProperties: false });
