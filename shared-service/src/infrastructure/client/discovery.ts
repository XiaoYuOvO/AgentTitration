import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { DiscoverySchema, RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import type { Discovery, RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";
import { decodeUtf8Json } from "./utf8-json.js";

const validateDiscovery = createValidator(DiscoverySchema);
const validateIdentity = createValidator(RuntimeIdentitySchema);

export enum DiscoveryFailureCode {
  DiscoveryUnavailable = "DISCOVERY_UNAVAILABLE",
  DiscoveryInvalid = "DISCOVERY_INVALID",
  DiscoveryTooLarge = "DISCOVERY_TOO_LARGE",
  DirectoryMismatch = "DIRECTORY_MISMATCH",
  Timeout = "TIMEOUT",
}
export type DiscoveryResult = { ok: true; discovery: Discovery } | { ok: false; code: DiscoveryFailureCode };
type ReadOptions = Readonly<{ runtime_directory: string; expected_identity: RuntimeDirectoryIdentity; max_bytes?: number; signal?: AbortSignal }>;
type ReadFailure = Extract<DiscoveryResult, { ok: false }>;

export function sameDirectory(left: RuntimeDirectoryIdentity, right: RuntimeDirectoryIdentity): boolean {
  return left.volume_id === right.volume_id && left.directory_file_id === right.directory_file_id;
}
function readLimit(maxBytes = 1024 * 1024): number {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) {
    throw new RangeError("发现信息读取上限必须为 1 至 1048576 字节。");
  }
  return maxBytes;
}
async function readBounded(file: FileHandle, maxBytes: number, signal: AbortSignal | undefined): Promise<Buffer | ReadFailure> {
  const bytes = Buffer.alloc(maxBytes + 1);
  let length = 0;
  while (length < bytes.length) {
    if (signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
    const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
    if (bytesRead === 0) break;
    length += bytesRead;
  }
  if (signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
  if (length > maxBytes) return { ok: false, code: DiscoveryFailureCode.DiscoveryTooLarge };
  return bytes.subarray(0, length);
}
function decodeDiscovery(bytes: Uint8Array, identity: RuntimeDirectoryIdentity): DiscoveryResult {
  let input: unknown;
  try { input = decodeUtf8Json(bytes); }
  catch { return { ok: false, code: DiscoveryFailureCode.DiscoveryInvalid }; }
  const validated = validateDiscovery(input);
  if (!validated.valid) return { ok: false, code: DiscoveryFailureCode.DiscoveryInvalid };
  if (!sameDirectory(validated.value.runtime_identity, identity)) return { ok: false, code: DiscoveryFailureCode.DirectoryMismatch };
  return { ok: true, discovery: validated.value };
}
export class DiscoveryReader {
  private readonly path: string;
  private readonly maxBytes: number;
  readonly expectedIdentity: Readonly<RuntimeDirectoryIdentity>;

  constructor(options: Omit<ReadOptions, "signal">) {
    this.maxBytes = readLimit(options.max_bytes);
    if (!isAbsolute(options.runtime_directory)) throw new TypeError("运行目录必须为绝对路径。");
    if (!validateIdentity(options.expected_identity).valid) throw new TypeError("预期目录身份无效。");
    this.path = join(options.runtime_directory, "discovery", "service.json");
    this.expectedIdentity = Object.freeze({ ...options.expected_identity });
  }

  async read(signal?: AbortSignal): Promise<DiscoveryResult> {
    if (signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
    try {
      const file = await open(this.path, "r");
      try {
        const bytes = await readBounded(file, this.maxBytes, signal);
        return Buffer.isBuffer(bytes) ? decodeDiscovery(bytes, this.expectedIdentity) : bytes;
      } finally { await file.close(); }
    } catch {
      return { ok: false, code: signal?.aborted ? DiscoveryFailureCode.Timeout : DiscoveryFailureCode.DiscoveryUnavailable };
    }
  }
}

export async function readDiscovery(options: ReadOptions): Promise<DiscoveryResult> {
  return new DiscoveryReader(options).read(options.signal);
}
