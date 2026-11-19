import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, Uuid, type DeepReadonly } from "./common.js";
import { PageCursorSchema, PageInputSchema } from "./layout-query.js";
import { VisionModelSnapshotSchema } from "./vision-project.js";

export const VisionModelGetInputSchema = Type.Object({ model_id: Uuid }, { additionalProperties: false });
export const VisionModelListInputSchema = PageInputSchema;
const summary = Type.Object({ ...Type.Omit(VisionModelSnapshotSchema, ["labels"]).properties, label_count: NonNegativeInteger },
  { additionalProperties: false });
export const VisionModelPageSchema = Type.Object({ items: Type.Array(summary), next_cursor: Type.Union([PageCursorSchema, Type.Null()]) },
  { additionalProperties: false });
export type VisionModelGetInput = DeepReadonly<Static<typeof VisionModelGetInputSchema>>;
export type VisionModelListInput = DeepReadonly<Static<typeof VisionModelListInputSchema>>;
export type VisionModelPage = DeepReadonly<Static<typeof VisionModelPageSchema>>;
