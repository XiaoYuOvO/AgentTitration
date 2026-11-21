import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { Type } from "@sinclair/typebox";
import type { Static } from "@sinclair/typebox";
import { NonNegativeInteger, PositiveInteger, Purpose, SchemaVersion, Sha256, Uuid } from "../../../../contracts/src/common.js";
import type { DeepReadonly } from "../../../../contracts/src/common.js";
import type { Principal } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import type { TaskLogPosition } from "./task-log-types.js";

const boundary = Type.Object({ record_seq: NonNegativeInteger, record_hash: Sha256 }, { additionalProperties: false });
const cursorSchema = Type.Object({ schema_version: SchemaVersion, service_instance_id: Uuid, purpose: Purpose,
  credential_version: PositiveInteger, task_id: Uuid, through_record_seq: NonNegativeInteger, through_record_hash: Sha256,
  durable_offset: NonNegativeInteger, segment_id: Uuid,
  position: Type.Object({ archive_index: Type.Optional(NonNegativeInteger), range_index: NonNegativeInteger, byte_offset: NonNegativeInteger, previous: boundary }, { additionalProperties: false }),
}, { additionalProperties: false });
const validate = createValidator(cursorSchema);
export type TaskLogCapture = Readonly<{ through_record_seq: number; through_record_hash: string; durable_offset: number; segment_id: string }>;
export type TaskLogCursorState = DeepReadonly<Static<typeof cursorSchema>>;
export class TaskLogCursorError extends Error { constructor() { super("Invalid task log cursor."); this.name = "TaskLogCursorError"; } }
export class TaskLogCursor {
  private readonly key = randomBytes(32);
  constructor(private readonly instance: string) {}
  write(principal: Principal, task_id: string, capture: TaskLogCapture, position: TaskLogPosition): string {
    const body = Buffer.from(JSON.stringify({ schema_version: 1, service_instance_id: this.instance, purpose: principal.purpose,
      credential_version: principal.credential_version, task_id, ...capture, position })).toString("base64url");
    return `${body}.${this.mac(body)}`;
  }
  read(token: string, principal: Principal, task_id: string): TaskLogCursorState {
    try {
      const parts = token.split("."), body = parts[0], signature = parts[1];
      if (token.length > 4096 || parts.length !== 2 || !body || !signature) throw new TaskLogCursorError();
      const expected = Buffer.from(this.mac(body)), actual = Buffer.from(signature);
      if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new TaskLogCursorError();
      const checked = validate(JSON.parse(Buffer.from(body, "base64url").toString("utf8")));
      if (!checked.valid) throw new TaskLogCursorError();
      const state = checked.value;
      if (state.service_instance_id !== this.instance || state.purpose !== principal.purpose || state.credential_version !== principal.credential_version || state.task_id !== task_id) throw new TaskLogCursorError();
      return state;
    } catch { throw new TaskLogCursorError(); }
  }
  private mac(body: string): string { return createHmac("sha256", this.key).update(body).digest("base64url"); }
}
