import { WriteOutcome } from "../../../../contracts/src/journal.js";
import { FileStatus } from "../../ports/platform.js";
import koffi from "koffi";
import type { FileResult } from "../../ports/platform.js";
import { createFileReadWin32Api } from "./win32-file-read.js";
import { Win32CallError } from "./win32-runtime.js";
import type { Win32Handle } from "./win32-runtime.js";

type AppendInput = Readonly<{ expected_offset: number; bytes: Uint8Array }>;

export function createFileWriteWin32Api() {
  const files = createFileReadWin32Api();
  const library = koffi.load("kernel32.dll");
  const seek = library.func("int __stdcall SetFilePointerEx(void *handle, int64_t distance, _Out_ int64_t *position, uint32_t method)");
  const writeFile = library.func("int __stdcall WriteFile(void *handle, const void *buffer, uint32_t count, _Out_ uint32_t *written, void *overlapped)");
  const flush = library.func("int __stdcall FlushFileBuffers(void *handle)");
  const getLastError = library.func("uint32_t __stdcall GetLastError()");
  const retainedWrites = new Set<object>();
  const failure = (operation: string) => new Win32CallError(operation, Number(getLastError()));
  const fault = (operation: string, cause: unknown, uncertain: boolean): FileResult<never> => ({
    status: FileStatus.Fault,
    error: {
      operation, phase: cause instanceof Win32CallError ? cause.operation : operation,
      code: cause instanceof Win32CallError ? cause.operation : "NATIVE_EXCEPTION",
      platform_code: cause instanceof Win32CallError ? cause.code : null,
      message: cause instanceof Error ? cause.message : String(cause),
      write_outcome: uncertain ? WriteOutcome.Uncertain : WriteOutcome.NotStarted,
    },
  });
  return {
    appendFull(handle: Win32Handle, input: AppendInput): FileResult<Readonly<{ start_offset: number; end_offset: number }>> {
      const { expected_offset, bytes } = input;
      if (!Number.isSafeInteger(expected_offset) || expected_offset < 0 || !Number.isSafeInteger(expected_offset + bytes.byteLength)) {
        return fault("appendFull", new Win32CallError("WriteRange", 87), false);
      }
      let attempted = false;
      let buffer: Buffer | undefined;
      let count: Buffer | undefined;
      try {
        if (files.size(handle) !== expected_offset) return fault("appendFull", new Win32CallError("OffsetMismatch", 87), false);
        buffer = Buffer.from(bytes);
        count = Buffer.alloc(4);
        if (!seek(handle.value, BigInt(expected_offset), null, 0)) throw failure("SetFilePointerEx");
        let written = 0;
        while (written < buffer.length) {
          const chunk = buffer.subarray(written, written + Math.min(buffer.length - written, 0xffff_ffff));
          attempted = true;
          if (!writeFile(handle.value, chunk, chunk.length, count, null)) throw failure("WriteFile");
          const actual = count.readUInt32LE(0);
          if (actual === 0 || actual > chunk.length) throw new Win32CallError("WriteFileProgress", 13);
          written += actual;
        }
        return { status: FileStatus.Ok, value: { start_offset: expected_offset, end_offset: expected_offset + written } };
      } catch (cause) {
        const uncertain = attempted || !(cause instanceof Win32CallError);
        if (uncertain) retainedWrites.add({ handle, input, buffer, count });
        return fault("appendFull", cause, uncertain);
      }
    },
    sync(handle: Win32Handle): FileResult<void> {
      try {
        if (!flush(handle.value)) throw failure("FlushFileBuffers");
        return { status: FileStatus.Ok, value: undefined };
      } catch (cause) {
        retainedWrites.add({ handle });
        return fault("sync", cause, true);
      }
    },
  };
}
