import { Type, type Static } from "@sinclair/typebox";
import { PositiveInteger, Sha256, Uuid } from "./common.js";
import { Steps } from "./device.js";
import { GeometryIssueSchema, HoleSchema, HoleTolerancesSchema } from "./layout-fixtures.js";
import { response } from "./service-http.js";

const strict = { additionalProperties: false };
const identity = { service_instance_id: Uuid, request_id: Uuid };
export const HoleCaptureInputSchema = Type.Object({ expected_layout_version: PositiveInteger, hole: HoleSchema }, strict);
export const HoleCaptureHttpSchema = Type.Object({ ...identity, ...HoleCaptureInputSchema.properties }, strict);
export const HolePlanInputSchema = Type.Object({ expected_layout_version: PositiveInteger,
  tolerances: Type.Optional(HoleTolerancesSchema),
  captures: Type.Array(Uuid, { uniqueItems: true, maxItems: 64 }) }, strict);
export const HolePlanConfirmSchema = Type.Object({ ...HolePlanInputSchema.properties, preview_hash: Sha256 }, strict);
export const HolePlanCommitSchema = Type.Object({ ...identity, ...HolePlanConfirmSchema.properties }, strict);
const point = Type.Object({ x: Type.Number(), y: Type.Number() }, strict);
const steps = Type.Object({ x: Steps, y: Steps }, strict);
export const HolePlanSchema = Type.Object({
  preview_hash: Sha256,
  before_version: PositiveInteger, after_version: PositiveInteger,
  points: Type.Array(Type.Object({ label: Type.String(), previous_mm: Type.Union([point, Type.Null()]),
    mm: point, steps: Type.Union([steps, Type.Null()]), required: Type.Boolean() }, strict)),
  deviations: Type.Array(Type.Object({ hole: HoleSchema, error_mm: Type.Number() }, strict)),
  pitch_mm: Type.Union([point, Type.Null()]), nominal_pitch_mm: Type.Union([point, Type.Null()]),
  issues: Type.Array(GeometryIssueSchema), independent_available: Type.Union([Type.Boolean(), Type.Null()]),
  can_save: Type.Boolean(),
}, strict);
export const HolePlanResponseSchema = response(HolePlanSchema);
export type HoleCaptureInput = Static<typeof HoleCaptureInputSchema>;
export type HolePlanInput = Static<typeof HolePlanInputSchema>;
export type HolePlanConfirm = Static<typeof HolePlanConfirmSchema>;
export type HolePlan = Static<typeof HolePlanSchema>;
