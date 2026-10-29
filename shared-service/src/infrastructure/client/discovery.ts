import { open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { DiscoverySchema, RuntimeIdentitySchema } from "../../../../contracts/src/runtime.js";
import type { Discovery, RuntimeDirectoryIdentity } from "../../../../contracts/src/runtime.js";
import { createValidator } from "../../../../contracts/src/validation.js";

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

export function sameDirectory(left: RuntimeDirectoryIdentity, right: RuntimeDirectoryIdentity): boolean {
  return left.volume_id === right.volume_id && left.directory_file_id === right.directory_file_id;
}

export async function readDiscovery(options: Readonly<{
  runtime_directory: string;
  expected_identity: RuntimeDirectoryIdentity;
  max_bytes?: number;
  signal?: AbortSignal;
}>): Promise<DiscoveryResult> {
  const maxBytes = options.max_bytes ?? 1024 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024 * 1024) {
    throw new RangeError("发现信息读取上限必须为 1 至 1048576 字节。");
  }
  if (!isAbsolute(options.runtime_directory)) throw new TypeError("运行目录必须为绝对路径。");
  if (!validateIdentity(options.expected_identity).valid) throw new TypeError("预期目录身份无效。");
  if (options.signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
  try {
    const file = await open(join(options.runtime_directory, "discovery", "service.json"), "r");
    try {
      const bytes = Buffer.alloc(maxBytes + 1);
      let length = 0;
      while (length < bytes.length) {
        if (options.signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
        const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
        if (bytesRead === 0) break;
        length += bytesRead;
      }
      if (options.signal?.aborted) return { ok: false, code: DiscoveryFailureCode.Timeout };
      if (length > maxBytes) return { ok: false, code: DiscoveryFailureCode.DiscoveryTooLarge };
      let input: unknown;
      try {
        input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
      } catch {
        return { ok: false, code: DiscoveryFailureCode.DiscoveryInvalid };
      }
      const validated = validateDiscovery(input);
      if (!validated.valid) return { ok: false, code: DiscoveryFailureCode.DiscoveryInvalid };
      if (!sameDirectory(validated.value.runtime_identity, options.expected_identity)) {
        return { ok: false, code: DiscoveryFailureCode.DirectoryMismatch };
      }
      return { ok: true, discovery: validated.value };
    } finally {
      await file.close();
    }
  } catch {
    return { ok: false, code: options.signal?.aborted ? DiscoveryFailureCode.Timeout : DiscoveryFailureCode.DiscoveryUnavailable };
  }
}
