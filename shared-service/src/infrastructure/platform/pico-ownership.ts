import { createHash } from "node:crypto";
import { isMainThread } from "node:worker_threads";
import koffi from "koffi";
import { SerialPort } from "serialport";
import type { ByteTransport } from "../../ports/device.js";
import { openSerialByteTransport } from "../device/serial-byte-transport.js";

const canonical = (id: string) => id.replace(/[a-z]/g, letter => letter.toUpperCase());
const held = new Set<string>();
const windowsMainThread = isMainThread && process.platform === "win32" && process.arch === "x64";

export enum PicoOwnershipCode {
  Occupied = "device_occupied", AccessDenied = "device_access_denied", PlatformError = "device_platform_error",
}

export class PicoOwnershipError extends Error {
  constructor(readonly code: PicoOwnershipCode) { super(code); }
}

async function resolvePort(instance: string): Promise<string> {
  const ports = await SerialPort.list();
  const matches = ports.filter(port => canonical(port.pnpId ?? "") === instance);
  const path = matches[0]?.path.toUpperCase();
  if (matches.length !== 1 || !path || !/^COM[1-9][0-9]*$/.test(path)
    || ports.filter(port => port.path.toUpperCase() === path).length !== 1) throw new Error("设备实例未唯一关联到串口。");
  return path;
}

export class PicoOwnership {
  private constructor(private readonly instance: string, private readonly unlock: () => void) {}
  private released = false;

  static acquire(id: string): PicoOwnership {
    if (!id.trim() || !windowsMainThread) throw new PicoOwnershipError(PicoOwnershipCode.PlatformError);
    const instance = canonical(id);
    if (held.has(instance)) throw new PicoOwnershipError(PicoOwnershipCode.Occupied);
    const library = koffi.load("kernel32.dll");
    const create = library.func("void * __stdcall CreateMutexW(void *security, int owner, str16 name)");
    const wait = library.func("uint32_t __stdcall WaitForSingleObject(void *handle, uint32_t timeout)");
    const close = library.func("int __stdcall CloseHandle(void *handle)");
    const release = library.func("int __stdcall ReleaseMutex(void *handle)");
    const lastError = library.func("uint32_t __stdcall GetLastError()");
    const failure = () => new PicoOwnershipError(lastError() === 5 ? PicoOwnershipCode.AccessDenied : PicoOwnershipCode.PlatformError);
    try {
      const handle = create(null, 0, "Global\\AT.Device." + createHash("sha256").update(instance).digest("hex"));
      if (!handle) throw failure();
      const result = wait(handle, 0);
      if (result !== 0 && result !== 128) {
        const error = result === 258 ? new PicoOwnershipError(PicoOwnershipCode.Occupied) : failure();
        close(handle);
        throw error;
      }
      held.add(instance);
      return new PicoOwnership(instance, () => {
        if (!release(handle) || !close(handle)) throw failure();
        held.delete(instance);
        library.unload();
      });
    } catch (error) { library.unload(); throw error; }
  }

  async open(): Promise<ByteTransport> {
    if (this.released) throw new Error("设备独占已释放。");
    const path = await resolvePort(this.instance);
    const link = await openSerialByteTransport(path);
    try {
      if (this.released || await resolvePort(this.instance) !== path) throw new Error("打开串口时设备身份发生变化。");
      return link;
    } catch (error) { await link.close(); throw error; }
  }

  release(): void {
    if (this.released) return;
    this.unlock();
    this.released = true;
  }
}
