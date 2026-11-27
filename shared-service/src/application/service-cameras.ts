import { ClientPurpose } from "../../../contracts/src/common.js";
import { ApiErrorCode, type ApiError } from "../../../contracts/src/runtime.js";
import { CameraState, maxPreviewBytes, type CameraFrame, type CameraSettings, type CameraView, type VisionCameraStream } from "../../../contracts/src/usb-camera.js";
import type { CameraSource } from "../ports/camera.js";
import type { RawCameraFormat } from "../ports/camera.js";
import { CameraCapture, type CaptureFrame } from "./camera-capture.js";

export type CameraRecord = Readonly<{ camera_id: string; key: string; name: string; version: number; agent_visible: boolean }>;
export type RawSnapshot = Readonly<{
  camera_id: string; sequence: number; captured_at: string; bgr24: Buffer;
  width: number; height: number; format: RawCameraFormat;
}>;
export type CameraStore = Readonly<{ initial: readonly CameraRecord[]; save: (records: readonly CameraRecord[]) => Promise<boolean> }>;
export type VisionCameraLease = Readonly<{ stream: VisionCameraStream | null; next: (after: number) => Promise<CaptureFrame | undefined>; release: () => void }>;
type CaptureSlot = { capture: CameraCapture; users: number; encoding: boolean; idle?: NodeJS.Timeout; vision?: symbol };
type Failure = { error: ApiError };
const fail = (code: ApiErrorCode, message: string, state?: CameraState): Failure =>
  ({ error: { code, message, details: state === undefined ? null : { camera_state: state } } });
const missing = () => fail(ApiErrorCode.NotFound, "当前用途无法访问该摄像头。");
const unavailable = () => fail(ApiErrorCode.DeviceNotReady, "摄像头采集暂不可用。", CameraState.Unavailable);
const busy = () => fail(ApiErrorCode.ExperimentBusy, "摄像头预览忙碌。", CameraState.Busy);

export class ServiceCameras {
  private records: readonly CameraRecord[];
  private readonly active = new Map<string, CaptureSlot>();
  private online = new Map<string, string>();
  private readonly abort = new AbortController();
  private operation: Promise<unknown> = Promise.resolve();
  private lastScan = -Infinity;
  private scanFailed = false;
  private writesUnconfirmed = false;

  constructor(private readonly source: CameraSource, private readonly store: CameraStore, private readonly nextId: () => string,
    private readonly previewDuringVision: (key: string) => boolean = () => !!source.openRaw && !!source.encodeJpeg) {
    this.records = store.initial;
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.operation.then(run);
    this.operation = next.catch(() => {});
    return next;
  }

  private async refresh(): Promise<void> {
    await this.serial(async () => {
      if (this.abort.signal.aborted || performance.now() - this.lastScan < 1500) return;
      this.lastScan = performance.now();
      try {
        const detected = await this.source.list(this.abort.signal);
        const additions = detected.filter(({ key }) => !this.records.some(row => row.key === key.toLowerCase()))
          .map(({ key, name }) => ({ camera_id: this.nextId(), key: key.toLowerCase(), name: name.slice(0, 256),
            version: 1, agent_visible: false }));
        const next = [...this.records, ...additions];
        if (additions.length && !await this.store.save(next)) throw new Error("Camera directory publication failed");
        this.records = next;
        this.online = new Map(detected.map(({ key }) => [key.toLowerCase(), key]));
        for (const [key, slot] of this.active) if (!this.online.has(key)) slot.capture.stop();
        this.scanFailed = false;
      } catch { this.scanFailed = true; }
    });
  }

  private find(id: string, purpose: ClientPurpose): CameraRecord | undefined {
    return this.records.find(row => row.camera_id === id.toLowerCase() &&
      (purpose === ClientPurpose.Management || (purpose === ClientPurpose.Mcp && row.agent_visible && !this.writesUnconfirmed)));
  }

  reference(id: string, purpose: ClientPurpose): boolean { return this.find(id, purpose) !== undefined; }

  private blocksPreview(key: string): boolean {
    return this.active.get(key)?.vision !== undefined && !this.previewDuringVision(key);
  }

  private view(record: CameraRecord): CameraView {
    const { key, ...view } = record;
    let state = CameraState.Ready;
    if (this.scanFailed) state = CameraState.Unavailable;
    else if (!this.online.has(key)) state = CameraState.Offline;
    else if (this.blocksPreview(key)) state = CameraState.Busy;
    else if (this.active.get(key)?.capture.ended) state = CameraState.Unavailable;
    return { ...view, state };
  }

  async list(purpose: ClientPurpose): Promise<{ items: CameraView[] }> {
    await this.refresh();
    return { items: this.records.filter(row => this.find(row.camera_id, purpose)).map(row => this.view(row)) };
  }

  checkSettings(id: string, expected: number): ApiError | null {
    const current = this.find(id, ClientPurpose.Management);
    if (!current) return missing().error;
    if (current.version !== expected || !Number.isSafeInteger(current.version + 1)) {
      return fail(ApiErrorCode.PreconditionFailed, "摄像头设置版本已变化或达上限。").error;
    }
    return null;
  }

  async settings(id: string, input: CameraSettings, authorized: () => boolean): Promise<CameraView | Failure> {
    await this.refresh();
    return this.serial(async () => {
      if (this.abort.signal.aborted || !authorized()) return fail(ApiErrorCode.PermissionDenied, "摄像头配置权限已失效。");
      const error = this.checkSettings(id, input.expected_version);
      if (error) return { error };
      const current = this.find(id, ClientPurpose.Management)!;
      const name = input.name.trim();
      if (current.name === name && current.agent_visible === input.agent_visible) return this.view(current);
      const updated = { ...current, name, agent_visible: input.agent_visible, version: current.version + 1 };
      const next = this.records.map(row => row === current ? updated : row);
      if (!await this.store.save(next)) {
        this.writesUnconfirmed = true;
        return fail(ApiErrorCode.StorageUnavailable, "摄像头设置未获持久化确认。");
      }
      this.writesUnconfirmed = false;
      this.records = next;
      return this.view(updated);
    });
  }

  private async acquire(key: string): Promise<CaptureSlot | undefined> {
    for (;;) {
      const endpoint = this.online.get(key);
      if (this.abort.signal.aborted || !endpoint || this.scanFailed) return;
      let slot = this.active.get(key);
      if (slot?.capture.ended) {
        await slot.capture.closed;
        if (this.active.get(key) === slot) this.active.delete(key);
        continue;
      }
      if (!slot) {
        const openRaw = this.source.openRaw?.bind(this.source);
        const frames = this.source.frames?.bind(this.source);
        if (!openRaw && !frames) return;
        const capture = openRaw ? new CameraCapture(signal => openRaw(endpoint, signal)) : new CameraCapture(signal => frames!(endpoint, signal));
        slot = { capture, users: 0, encoding: false };
        this.active.set(key, slot);
      }
      clearTimeout(slot.idle);
      slot.users++;
      return slot;
    }
  }

  private release(key: string, slot: CaptureSlot): void {
    if (--slot.users > 0 || this.abort.signal.aborted) return;
    slot.idle = setTimeout(() => {
      slot.capture.stop();
      void slot.capture.closed.then(() => {
        if (this.active.get(key) === slot && !slot.users) this.active.delete(key);
      });
    }, 2000).unref();
  }

  private async captureJpeg(slot: CaptureSlot, signal?: AbortSignal): Promise<CaptureFrame | undefined> {
    if (this.source.openRaw) {
      const sample = await slot.capture.nextRaw(0, signal);
      if (!sample || !this.source.encodeJpeg) return undefined;
      const jpeg = await this.source.encodeJpeg(sample.bgr24, sample.format, signal);
      return { sequence: sample.sequence, captured_at: sample.captured_at, received_ms: sample.received_ms, jpeg };
    }
    return slot.capture.next(0, signal);
  }

  async snapshot(id: string, purpose: ClientPurpose, authorized: () => boolean, signal?: AbortSignal): Promise<CameraFrame | Failure> {
    await this.refresh();
    const record = this.find(id, purpose);
    if (!record || !authorized()) return missing();
    if (this.blocksPreview(record.key)) return busy();
    if (!this.scanFailed && !this.online.has(record.key)) return fail(ApiErrorCode.DeviceNotReady, "摄像头已离线。", CameraState.Offline);
    const slot = await this.acquire(record.key);
    if (!slot) return unavailable();
    if (slot.encoding || this.blocksPreview(record.key)) {
      this.release(record.key, slot);
      return busy();
    }
    const deadline = AbortSignal.timeout(3000);
    const preview = AbortSignal.any(signal ? [this.abort.signal, deadline, signal] : [this.abort.signal, deadline]);
    slot.encoding = true;
    try {
      const frame = await this.captureJpeg(slot, preview);
      return this.previewResult(record, frame, () => authorized() && !!this.find(id, purpose));
    } catch {
      return unavailable();
    } finally {
      slot.encoding = false;
      this.release(record.key, slot);
    }
  }

  private previewResult(record: CameraRecord, frame: CaptureFrame | undefined, authorized: () => boolean): CameraFrame | Failure {
    if (!authorized()) return missing();
    if (this.blocksPreview(record.key)) return busy();
    if (!frame || frame.jpeg.length > maxPreviewBytes) return unavailable();
    return { camera_id: record.camera_id, sequence: frame.sequence, captured_at: frame.captured_at, jpeg_base64: frame.jpeg.toString("base64") };
  }

  get directShowDevice() { return this.source.directShowDevice === true; }

  async rawSnapshot(id: string, purpose: ClientPurpose, authorized: () => boolean, signal?: AbortSignal): Promise<RawSnapshot | Failure> {
    await this.refresh();
    const record = this.find(id, purpose);
    if (!record || !authorized()) return missing();
    if (this.blocksPreview(record.key)) return busy();
    if (!this.source.openRaw) return unavailable();
    if (!this.scanFailed && !this.online.has(record.key)) return fail(ApiErrorCode.DeviceNotReady, "摄像头已离线。", CameraState.Offline);
    const slot = await this.acquire(record.key);
    if (!slot) return unavailable();
    const deadline = AbortSignal.timeout(3000);
    const preview = AbortSignal.any(signal ? [this.abort.signal, deadline, signal] : [this.abort.signal, deadline]);
    try {
      const sample = await slot.capture.nextRaw(0, preview);
      if (!sample || !authorized()) return unavailable();
      return { camera_id: record.camera_id, sequence: sample.sequence, captured_at: sample.captured_at,
        bgr24: sample.bgr24, width: sample.format.width, height: sample.format.height, format: sample.format };
    } catch {
      return unavailable();
    } finally {
      this.release(record.key, slot);
    }
  }

  async encodeAnnotatedJpeg(bgr24: Buffer, format: RawCameraFormat): Promise<Buffer | null> {
    const encode = this.source.encodeJpeg?.bind(this.source);
    return encode ? encode(bgr24, format) : null;
  }
  async deviceKeyForVision(id: string): Promise<string | undefined> {
    await this.refresh();
    const record = this.find(id, ClientPurpose.Management);
    return record && !this.scanFailed ? this.online.get(record.key) : undefined;
  }

  async availableForVision(id: string): Promise<boolean> {
    const record = this.find(id, ClientPurpose.Management);
    if (!record || this.active.get(record.key)?.vision !== undefined) return false;
    try { return (await this.source.list(this.abort.signal)).some(entry => entry.key.toLowerCase() === record.key); }
    catch { return false; }
  }

  async acquireVision(id: string, abort?: AbortSignal): Promise<VisionCameraLease | undefined> {
    await this.refresh();
    const record = this.find(id, ClientPurpose.Management);
    if (!record || !this.online.has(record.key)) return;
    const slot = await this.acquire(record.key);
    if (!slot) return;
    if (slot.vision !== undefined) { this.release(record.key, slot); return; }
    const owner = Symbol();
    const lease = new AbortController();
    slot.vision = owner;
    const stream = await slot.capture.descriptor(record.camera_id, abort);
    if (this.source.openRaw && !stream) {
      lease.abort();
      delete slot.vision;
      this.release(record.key, slot);
      return;
    }
    return {
      stream,
      next: async (after: number) => {
        if (this.source.openRaw) {
          const sample = await slot.capture.nextRaw(after, lease.signal);
          if (!sample || !this.source.encodeJpeg) return undefined;
          const jpeg = await this.source.encodeJpeg(sample.bgr24, sample.format, lease.signal);
          return { sequence: sample.sequence, captured_at: sample.captured_at, received_ms: sample.received_ms, jpeg };
        }
        return slot.capture.next(after, lease.signal);
      },
      release: () => {
        if (slot.vision !== owner) return;
        lease.abort();
        delete slot.vision;
        this.release(record.key, slot);
      },
    };
  }

  async stop(): Promise<void> {
    this.abort.abort();
    const slots = [...this.active.values()];
    for (const slot of slots) { clearTimeout(slot.idle); slot.capture.stop(); }
    await Promise.all([this.operation, ...slots.map(slot => slot.capture.closed)]);
  }
}
