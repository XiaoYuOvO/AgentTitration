import { Type, type Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Uuid } from "../../../../contracts/src/common.js";
import { RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { PlatformFault } from "../../ports/platform.js";

export const READ_SESSION_LIMITS = {
  requests: 32, bytes: 16_777_216, read_bytes: 1_048_576, deadline_ms: 30_000,
  files: 32, handles: 1024, path_segments: 64,
} as const;

const BootSchema = Type.Object({ generation: Uuid, identity: RuntimeIdentitySchema, writable: Type.Optional(Type.Boolean()) }, { additionalProperties: false });
const header = { version: Type.Literal(1), generation: Uuid, request_id: NonNegativeInteger };
const RequestSchema = Type.Union([
  Type.Object({ ...header, op: Type.Literal("open"), path: Type.String({ minLength: 1 }),
    mode: Type.Optional(Type.Union([Type.Literal("read"), Type.Literal("append")])) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("create"), path: Type.String({ minLength: 1 }) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("append"), file_id: PositiveInteger, expected_offset: NonNegativeInteger,
    bytes: Type.Unknown() }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("sync"), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("read"), file_id: PositiveInteger, offset: NonNegativeInteger,
    max_bytes: Type.Integer({ minimum: 0, maximum: READ_SESSION_LIMITS.read_bytes }) }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("close"), file_id: PositiveInteger }, { additionalProperties: false }),
  Type.Object({ ...header, op: Type.Literal("shutdown") }, { additionalProperties: false }),
]);
const FaultSchema = Type.Object({
  operation: Type.String(), phase: Type.String(), code: Type.String(),
  platform_code: Type.Union([Type.String(), Type.Number(), Type.Null()]), message: Type.String(),
  write_outcome: Type.Union([Type.Literal("not_started"), Type.Literal("uncertain")]),
}, { additionalProperties: false });
const ReplySchema = Type.Object({
  ...header,
  kind: Type.Union((["ready", "opened", "read", "appended", "synced", "closed", "drained", "fault", "invalidated"] as const).map((kind) => Type.Literal(kind))),
  file_id: Type.Optional(PositiveInteger), bytes: Type.Optional(Type.Unknown()), eof: Type.Optional(Type.Boolean()),
  start_offset: Type.Optional(NonNegativeInteger), end_offset: Type.Optional(NonNegativeInteger),
  error: Type.Optional(FaultSchema), held_handles: Type.Optional(NonNegativeInteger), retained_attempts: Type.Optional(NonNegativeInteger),
}, { additionalProperties: false });

export type ReadSessionBoot = Static<typeof BootSchema>;
export type ReadSessionRequest = Static<typeof RequestSchema>;
export type ReadSessionReply = Static<typeof ReplySchema>;
type WithoutHeader<T> = T extends unknown ? Omit<T, keyof typeof header> : never;
export type ReadSessionOperation = WithoutHeader<ReadSessionRequest>;
export const validateReadSessionBoot = createValidator(BootSchema);
export const validateReadSessionRequest = createValidator(RequestSchema);
export const validateReadSessionReply = createValidator(ReplySchema);

export function isMutatingFileOperation(op: ReadSessionRequest["op"]): boolean {
  return op === "create" || op === "append" || op === "sync";
}

export function readSessionFault(
  operation: string, code: string, message: string, platform_code: string | number | null = null,
): PlatformFault {
  return { operation, phase: operation, code, platform_code, message, write_outcome: "not_started" };
}
