import type { VisionCameraStream } from "../../../contracts/src/usb-camera.js";

export type CameraDevice = Readonly<{ key: string; name: string }>;
export type RawCameraFormat = Readonly<{ width: number; height: number; fps: number }>;
export type SharedCameraSample = Readonly<{
  sequence: number;
  captured_at: string;
  captured_at_ms: number;
  received_ms: number;
  bgr24: Buffer;
  format: RawCameraFormat;
}>;
export interface SharedCameraBuffer {
  descriptor(camera_id: string): VisionCameraStream;
  write(bgr24: Buffer, capturedAtMs: number): number;
  latest(): SharedCameraSample | null;
  close(): void;
}
export type RawCameraStream = Readonly<{ format: RawCameraFormat; frames: AsyncIterable<Buffer>; shared: SharedCameraBuffer }>;
export interface CameraSource {
  readonly directShowDevice?: boolean;
  list(signal: AbortSignal): Promise<readonly CameraDevice[]>;
  openRaw?(key: string, signal: AbortSignal): Promise<RawCameraStream>;
  frames?(key: string, signal: AbortSignal): AsyncIterable<Buffer>;
  encodeJpeg?(bgr24: Buffer, format: RawCameraFormat, signal?: AbortSignal): Promise<Buffer>;
}
