import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, type DeepReadonly } from "./common.js";
import { PageCursorSchema, PageInputSchema } from "./layout-query.js";
import { VisionProjectContentSchema, VisionProjectSnapshotSchema } from "./vision-project.js";

export const VisionProjectListInputSchema = PageInputSchema;
const summary = Type.Object({ ...Type.Omit(VisionProjectSnapshotSchema, ["content"]).properties,
  name: VisionProjectContentSchema.properties.name, end_point_count: NonNegativeInteger }, { additionalProperties: false });
export const VisionProjectPageSchema = Type.Object({ items: Type.Array(summary), next_cursor: Type.Union([PageCursorSchema, Type.Null()]) }, { additionalProperties: false });
export type VisionProjectListInput = DeepReadonly<Static<typeof VisionProjectListInputSchema>>;
export type VisionProjectPage = DeepReadonly<Static<typeof VisionProjectPageSchema>>;

export function visionListPath(path: string, { limit, cursor }: Static<typeof PageInputSchema>) {
  const params = new URLSearchParams();
  if (limit !== undefined) params.set("limit", String(limit));
  if (cursor !== undefined) params.set("cursor", cursor);
  return path + (params.size ? "?" + params : "");
}
