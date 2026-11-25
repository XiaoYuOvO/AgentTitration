import { randomUUID } from "node:crypto";
import koffi from "koffi";
import { CameraPixelFormat, type VisionCameraStream } from "../../../../contracts/src/usb-camera.js";
import type { RawCameraFormat, SharedCameraBuffer, SharedCameraSample } from "../../ports/camera.js";

export const SHARED_CAMERA_MAGIC = 0x4154434d;
export const SHARED_CAMERA_VERSION = 1;
export const SHARED_CAMERA_HEADER_BYTES = 64;
export const SHARED_CAMERA_SLOT_COUNT = 3;
export const SHARED_CAMERA_FLAG_ENDED = 1;

type Win32SharedBindings = {
  createMapping: (hFile: bigint, attr: null, protect: number, maxHigh: number, maxLow: number, name: string) => unknown;
  mapView: (hMap: unknown, access: number, offHigh: number, offLow: number, bytes: number) => unknown;
  unmapView: (ptr: unknown) => number;
  createEvent: (attr: null, manualReset: number, initialState: number, name: string) => unknown;
  setEvent: (hEvent: unknown) => number;
  closeHandle: (handle: unknown) => number;
  moveMemory: (dst: bigint, src: Buffer, len: number) => void;
  readMemory: (dst: Buffer, src: bigint, len: number) => void;
};

let cachedWin32: Win32SharedBindings | undefined;
function win32Bindings(): Win32SharedBindings {
  if (cachedWin32) return cachedWin32;
  const k32 = koffi.load("kernel32.dll");
  cachedWin32 = {
    createMapping: k32.func("void * __stdcall CreateFileMappingW(uintptr_t hFile, void *lpAttr, uint32_t flProtect, uint32_t dwMaxHigh, uint32_t dwMaxLow, str16 lpName)"),
    mapView: k32.func("void * __stdcall MapViewOfFile(void *hMap, uint32_t dwAccess, uint32_t offHigh, uint32_t offLow, uintptr_t bytes)"),
    unmapView: k32.func("int __stdcall UnmapViewOfFile(void *lpBase)"),
    createEvent: k32.func("void * __stdcall CreateEventW(void *lpAttr, int bManualReset, int bInitialState, str16 lpName)"),
    setEvent: k32.func("int __stdcall SetEvent(void *hEvent)"),
    closeHandle: k32.func("int __stdcall CloseHandle(void *hObject)"),
    moveMemory: k32.func("void __stdcall RtlMoveMemory(uintptr_t dst, const uint8_t *src, uintptr_t len)"),
    readMemory: k32.func("void __stdcall RtlMoveMemory(_Out_ uint8_t *dst, uintptr_t src, uintptr_t len)"),
  };
  return cachedWin32;
}

abstract class BaseSharedCameraBuffer implements SharedCameraBuffer {
  readonly stride: number;
  readonly slot_bytes: number;
  readonly mapping_name: string;
  readonly event_name: string;
  protected sequence = 0;
  protected active_slot = 0;
  protected flags = 0;
  protected captured_at_ms = 0;
  protected received_ms = 0;
  protected closed = false;

  constructor(readonly format: RawCameraFormat, id = randomUUID()) {
    this.stride = format.width * 3;
    this.slot_bytes = this.stride * format.height;
    this.mapping_name = `Local\\AT_CAM_${id}`;
    this.event_name = `Local\\AT_CAM_EVT_${id}`;
  }

  descriptor(camera_id: string): VisionCameraStream {
    return {
      camera_id,
      mapping_name: this.mapping_name,
      event_name: this.event_name,
      pixel_format: CameraPixelFormat.Bgr24,
      width: this.format.width,
      height: this.format.height,
      fps: this.format.fps,
      stride: this.stride,
      slot_count: SHARED_CAMERA_SLOT_COUNT,
      slot_bytes: this.slot_bytes,
      header_bytes: SHARED_CAMERA_HEADER_BYTES,
    };
  }

  protected writeHeader(target: Buffer): void {
    target.writeUInt32LE(SHARED_CAMERA_MAGIC, 0);
    target.writeUInt32LE(SHARED_CAMERA_VERSION, 4);
    target.writeUInt32LE(this.format.width, 8);
    target.writeUInt32LE(this.format.height, 12);
    target.writeUInt32LE(this.format.fps, 16);
    target.writeUInt32LE(this.stride, 20);
    target.writeUInt32LE(SHARED_CAMERA_SLOT_COUNT, 24);
    target.writeUInt32LE(this.slot_bytes, 28);
    this.writeHeaderTail(target.subarray(32, 64));
  }

  protected writeHeaderTail(tail: Buffer): void {
    tail.writeUInt32LE(this.active_slot, 0);
    tail.writeUInt32LE(this.flags, 4);
    tail.writeBigUInt64LE(BigInt(this.sequence), 8);
    tail.writeBigInt64LE(BigInt(this.captured_at_ms), 16);
    tail.writeBigUInt64LE(0n, 24);
  }

  abstract write(bgr24: Buffer, capturedAtMs: number): number;
  abstract latest(): SharedCameraSample | null;
  abstract close(): void;
}

class MemorySharedCameraBuffer extends BaseSharedCameraBuffer {
  private readonly slots: Buffer[];

  constructor(format: RawCameraFormat) {
    super(format);
    this.slots = Array.from({ length: SHARED_CAMERA_SLOT_COUNT }, () => Buffer.allocUnsafe(this.slot_bytes));
  }

  override write(bgr24: Buffer, capturedAtMs: number): number {
    if (this.closed || bgr24.length !== this.slot_bytes) throw new Error("Invalid raw camera frame.");
    const nextSlot = this.sequence === 0 ? 0 : (this.active_slot + 1) % SHARED_CAMERA_SLOT_COUNT;
    bgr24.copy(this.slots[nextSlot]!);
    this.active_slot = nextSlot;
    this.captured_at_ms = capturedAtMs;
    this.received_ms = performance.now();
    return ++this.sequence;
  }

  override latest(): SharedCameraSample | null {
    if (this.closed || this.sequence === 0) return null;
    const bgr24 = Buffer.from(this.slots[this.active_slot]!);
    return {
      sequence: this.sequence,
      captured_at: new Date(this.captured_at_ms).toISOString(),
      captured_at_ms: this.captured_at_ms,
      received_ms: this.received_ms,
      bgr24,
      format: this.format,
    };
  }

  override close(): void {
    this.closed = true;
    this.flags |= SHARED_CAMERA_FLAG_ENDED;
  }
}

class Win32SharedCameraBuffer extends BaseSharedCameraBuffer {
  private readonly api = win32Bindings();
  private readonly mapping: unknown;
  private readonly view: unknown;
  private readonly baseAddress: bigint;
  private readonly event: unknown;
  private readonly tail = Buffer.alloc(32);

  constructor(format: RawCameraFormat) {
    super(format);
    const total = SHARED_CAMERA_HEADER_BYTES + this.slot_bytes * SHARED_CAMERA_SLOT_COUNT;
    if (total > 0xffffffff) throw new Error("Shared camera buffer exceeds 4 GiB.");
    this.mapping = this.api.createMapping(0xffffffffffffffffn, null, 0x04, 0, total, this.mapping_name);
    if (!this.mapping) throw new Error("CreateFileMappingW failed.");
    this.view = this.api.mapView(this.mapping, 0x000f001f, 0, 0, total);
    if (!this.view) {
      this.api.closeHandle(this.mapping);
      throw new Error("MapViewOfFile failed.");
    }
    this.event = this.api.createEvent(null, 0, 0, this.event_name);
    if (!this.event) {
      this.api.unmapView(this.view);
      this.api.closeHandle(this.mapping);
      throw new Error("CreateEventW failed.");
    }
    this.baseAddress = koffi.address(this.view);
    const header = Buffer.alloc(SHARED_CAMERA_HEADER_BYTES);
    this.writeHeader(header);
    this.api.moveMemory(this.baseAddress, header, header.length);
  }

  override write(bgr24: Buffer, capturedAtMs: number): number {
    if (this.closed || bgr24.length !== this.slot_bytes) throw new Error("Invalid raw camera frame.");
    const nextSlot = this.sequence === 0 ? 0 : (this.active_slot + 1) % SHARED_CAMERA_SLOT_COUNT;
    const slotOffset = SHARED_CAMERA_HEADER_BYTES + nextSlot * this.slot_bytes;
    this.api.moveMemory(this.baseAddress + BigInt(slotOffset), bgr24, this.slot_bytes);
    this.active_slot = nextSlot;
    this.captured_at_ms = capturedAtMs;
    this.received_ms = performance.now();
    this.sequence += 1;
    this.writeHeaderTail(this.tail);
    this.api.moveMemory(this.baseAddress + 32n, this.tail, this.tail.length);
    this.api.setEvent(this.event);
    return this.sequence;
  }

  override latest(): SharedCameraSample | null {
    if (this.closed || this.sequence === 0) return null;
    const head = Buffer.allocUnsafe(SHARED_CAMERA_HEADER_BYTES);
    const confirm = Buffer.allocUnsafe(SHARED_CAMERA_HEADER_BYTES);
    const pixels = Buffer.allocUnsafe(this.slot_bytes);
    for (let attempt = 0; attempt < 3; attempt++) {
      this.api.readMemory(head, this.baseAddress, SHARED_CAMERA_HEADER_BYTES);
      const seq1 = Number(head.readBigUInt64LE(40));
      if (seq1 === 0) return null;
      const slot = head.readUInt32LE(32);
      const capturedAtMs = Number(head.readBigInt64LE(48));
      const slotAddress = this.baseAddress + BigInt(SHARED_CAMERA_HEADER_BYTES + slot * this.slot_bytes);
      this.api.readMemory(pixels, slotAddress, this.slot_bytes);
      this.api.readMemory(confirm, this.baseAddress, SHARED_CAMERA_HEADER_BYTES);
      if (Number(confirm.readBigUInt64LE(40)) === seq1) {
        return {
          sequence: seq1,
          captured_at: new Date(capturedAtMs).toISOString(),
          captured_at_ms: capturedAtMs,
          received_ms: this.received_ms,
          bgr24: pixels,
          format: this.format,
        };
      }
    }
    return null;
  }

  override close(): void {
    if (this.closed) return;
    this.closed = true;
    this.flags |= SHARED_CAMERA_FLAG_ENDED;
    this.writeHeaderTail(this.tail);
    this.api.moveMemory(this.baseAddress + 32n, this.tail, this.tail.length);
    this.api.setEvent(this.event);
    this.api.unmapView(this.view);
    this.api.closeHandle(this.mapping);
    this.api.closeHandle(this.event);
  }
}

export function createSharedCameraBuffer(format: RawCameraFormat): SharedCameraBuffer {
  return process.platform === "win32" && process.arch === "x64"
    ? new Win32SharedCameraBuffer(format)
    : new MemorySharedCameraBuffer(format);
}
