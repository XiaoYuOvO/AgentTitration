import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { LayoutCursor } from "../../application/service-layout-query.js";

export class RuntimeLayoutCursor implements LayoutCursor {
  private readonly key = randomBytes(32);

  write(scope: string, offset: number): string {
    return `${offset}.${this.signature(scope, offset)}`;
  }

  read(scope: string, cursor: string): number | null {
    const [raw, signature, extra] = cursor.split(".");
    const offset = Number(raw);
    if (extra !== undefined || !signature || !Number.isSafeInteger(offset) || offset < 1 || String(offset) !== raw) return null;
    const expected = Buffer.from(this.signature(scope, offset));
    const received = Buffer.from(signature);
    return expected.length === received.length && timingSafeEqual(expected, received) ? offset : null;
  }

  private signature(scope: string, offset: number): string {
    return createHmac("sha256", this.key).update(JSON.stringify([scope, offset])).digest("base64url");
  }
}
