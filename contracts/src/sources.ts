export enum SourceContainerKind {
  Grid = "grid",
  Fixed = "fixed",
}
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, SchemaVersion, Uuid } from "./common.js";

const fields = {
  schema_version: SchemaVersion, source_id: Uuid, version: PositiveInteger,
  capacity_ml: Type.Union([Type.Number({ exclusiveMinimum: 0 }), Type.Null()]), active: Type.Boolean(),
};
export const SourceContainerSchema = Type.Union([
  Type.Object({
    ...fields, kind: Type.Literal(SourceContainerKind.Grid), batch_id: Uuid,
    grid: Type.Object({ x: NonNegativeInteger, y: NonNegativeInteger }, { additionalProperties: false }),
  }, { additionalProperties: false }),
  Type.Object({
    ...fields, kind: Type.Literal(SourceContainerKind.Fixed), batch_id: Type.Union([Uuid, Type.Null()]), grid: Type.Null(),
  }, { additionalProperties: false }),
]);
export type SourceContainer = Static<typeof SourceContainerSchema>;
