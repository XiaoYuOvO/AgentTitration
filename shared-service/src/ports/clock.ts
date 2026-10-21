export interface Clock {
  now(): number;
  monotonicNow(): number;
  sleep(duration_ms: number, signal?: AbortSignal): Promise<void>;
}
