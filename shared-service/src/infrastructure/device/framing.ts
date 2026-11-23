import { FrameKind, FrameParseKind, FrameParseError } from "../../ports/device.js";
import { SyncOperation } from "../../../../contracts/src/device.js";
import type { FrameParseResult, WireFrame } from "../../ports/device.js";
import { crc16CcittFalse } from "./crc16.js";

const MAX_REQUEST_ID = 2_147_483_647;
const invalidIdentifier = /[^A-Za-z0-9._-]/;

function checkLimit(maxFrameBytes: number): void {
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1) {
    throw new RangeError("maxFrameBytes must be a positive safe integer");
  }
}

function validEnvelope(frame: WireFrame): boolean {
  if (!Object.values(FrameKind).includes(frame.kind)
    || !Number.isInteger(frame.id) || frame.id < 0 || frame.id > MAX_REQUEST_ID
    || !frame.code || invalidIdentifier.test(frame.code)) return false;
  if (frame.kind === FrameKind.Q) return (frame.code === SyncOperation.Sync) === (frame.id === 0);
  return frame.kind !== FrameKind.A || frame.id > 0;
}

export function encodeFrame(frame: WireFrame, maxFrameBytes: number): Uint8Array {
  checkLimit(maxFrameBytes);
  if (!validEnvelope(frame) || !frame.data || /[^\x21-\x7e]|[|*]/.test(frame.data)) {
    throw new TypeError("Invalid AT1 frame envelope or data");
  }
  const body = `AT1|${frame.kind}|${frame.id}|${frame.code}|${frame.data}`;
  if (body.length + 6 > maxFrameBytes) throw new RangeError("AT1 frame exceeds maxFrameBytes");
  const checksum = crc16CcittFalse(Buffer.from(body, "ascii")).toString(16).toUpperCase().padStart(4, "0");
  return Buffer.from(`${body}*${checksum}\n`, "ascii");
}

function parseLine(bytes: Uint8Array): FrameParseResult {
  const error = (code: FrameParseError.BadFrame | FrameParseError.BadCrc, received_id: number | null = null): FrameParseResult =>
    ({ kind: FrameParseKind.Error, code, received_id });
  const bodyBytes = bytes.at(-1) === 13 ? bytes.subarray(0, -1) : bytes;
  for (const byte of bodyBytes) {
    if (byte < 0x21 || byte > 0x7e) return error(FrameParseError.BadFrame);
  }
  const line = Buffer.from(bodyBytes).toString("ascii");
  const match = /^([^*]+)\*([0-9A-F]{4})$/.exec(line);
  if (!match) return error(FrameParseError.BadFrame);
  const body = match[1]!;
  if (crc16CcittFalse(Buffer.from(body, "ascii")) !== Number.parseInt(match[2]!, 16)) {
    return error(FrameParseError.BadCrc);
  }
  const fields = body.split("|");
  const idText = fields[2];
  const id = idText !== undefined && /^[0-9]+$/.test(idText) ? Number(idText) : NaN;
  const receivedId = Number.isInteger(id) && id >= 0 && id <= MAX_REQUEST_ID ? id : null;
  if (fields.length !== 5 || fields[0] !== "AT1" || receivedId === null) return error(FrameParseError.BadFrame, receivedId);
  const kind = Object.values(FrameKind).find((value) => value === fields[1]);
  if (kind === undefined) return error(FrameParseError.BadFrame, receivedId);
  const frame: WireFrame = { kind, id, code: fields[3]!, data: fields[4]! };
  if (!frame.data || !validEnvelope(frame)) return error(FrameParseError.BadFrame, receivedId);
  return { kind: FrameParseKind.Frame, frame };
}

export class FrameDecoder {
  private readonly buffer: Uint8Array;
  private length = 0;
  private discarding = false;

  constructor(maxFrameBytes: number) {
    checkLimit(maxFrameBytes);
    this.buffer = new Uint8Array(maxFrameBytes - 1);
  }

  *push(bytes: Uint8Array, observe?: (frame: WireFrame, bytes: Uint8Array) => void): Generator<FrameParseResult, void> {
    for (const byte of bytes) {
      if (this.discarding) {
        if (byte === 10) this.discarding = false;
        continue;
      }
      if (byte === 10) {
        const result = parseLine(this.buffer.subarray(0, this.length));
        if (result.kind === FrameParseKind.Frame) observe?.(result.frame, this.buffer.subarray(0, this.length));
        this.length = 0;
        yield result;
      } else if (this.length === this.buffer.length) {
        this.length = 0;
        this.discarding = true;
        yield { kind: FrameParseKind.Error, code: FrameParseError.FrameTooLong, received_id: null };
      } else {
        this.buffer[this.length] = byte;
        this.length += 1;
      }
    }
  }
}
