import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { PositiveInteger, Uuid } from "./common.js";
import type { DeepReadonly } from "./common.js";
import { LayoutSchema } from "./layout.js";
import { SourceContainerSchema } from "./sources.js";

export const PageCursorSchema = Type.String({ pattern: "^[1-9][0-9]{0,15}\\.[A-Za-z0-9_-]{43}(?![\\s\\S])" });
export const PageInputSchema = Type.Object({ limit: Type.Optional(PositiveInteger), cursor: Type.Optional(PageCursorSchema) }, { additionalProperties: false });
export const LayoutGetInputSchema = Type.Object({ task_id: Type.Optional(Uuid), ...PageInputSchema.properties }, { additionalProperties: false });
export const LayoutPageSchema = Type.Object({ task_id: Type.Union([Uuid, Type.Null()]),
  required_waste_ids: Type.Array(Uuid, { uniqueItems: true }), layout: LayoutSchema, sources: Type.Array(SourceContainerSchema), next_cursor: Type.Union([PageCursorSchema, Type.Null()]),
}, { additionalProperties: false });
export type LayoutGetInput = DeepReadonly<Static<typeof LayoutGetInputSchema>>;
export type LayoutPage = DeepReadonly<Static<typeof LayoutPageSchema>>;
