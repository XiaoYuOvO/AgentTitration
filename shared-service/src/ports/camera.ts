export type CameraDevice = Readonly<{ key: string; name: string }>;
export interface CameraSource {
  list(signal: AbortSignal): Promise<readonly CameraDevice[]>;
  frames(key: string, signal: AbortSignal): AsyncIterable<Buffer>;
}
