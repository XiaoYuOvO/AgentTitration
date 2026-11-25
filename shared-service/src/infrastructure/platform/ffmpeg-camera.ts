import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";

import type { CameraDevice, CameraSource } from "../../ports/camera.js";

const boundary = "--atframe\r\n";
const delimiter = "\r\n\r\n";
const maxFrame = 8 * 1024 * 1024;

function frameLength(header: string): number {
  const size = /(?:^|\r\n)Content-length: ([1-9][0-9]*)$/i.exec(header);
  const length = Number(size?.[1]);
  if (!header.startsWith(boundary) || !Number.isSafeInteger(length) || length < 4 || length > maxFrame) {
    throw new Error("Invalid camera frame length");
  }
  return length;
}

export async function* readCameraFrames(stream: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  let pending: Buffer = Buffer.alloc(0);
  let length = 0;
  for await (const chunk of stream) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    while (pending.length) {
      if (length === 0) {
        const end = pending.indexOf(delimiter);
        if (end < 0) {
          if (pending.length > 512) throw new Error("Invalid camera frame header");
          break;
        }
        length = frameLength(pending.toString("ascii", 0, end).replace(/^\r\n/, ""));
        pending = pending.subarray(end + delimiter.length);
      }
      if (pending.length < length) break;
      const jpeg = pending.subarray(0, length);
      pending = pending.subarray(length);
      length = 0;
      if (jpeg.readUInt16BE(0) !== 0xffd8 || jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9) {
        throw new Error("Incomplete camera JPEG");
      }
      yield jpeg;
    }
  }
}

export function directShowDevices(output: string): readonly CameraDevice[] {
  const devices = new Map<string, CameraDevice>();
  const lines = output.split(/\r?\n/);
  for (let index = 0; index + 1 < lines.length; index++) {
    const label = /\[dshow [^\]]+\] "(.+)" \(video\)$/.exec(lines[index]!);
    const identity = /\[dshow [^\]]+\]\s+Alternative name "(.+)"$/.exec(lines[index + 1]!);
    if (label && identity) devices.set(identity[1]!.toLowerCase(), { key: identity[1]!, name: label[1]! });
  }
  return [...devices.values()];
}

export async function* ffmpegFrames(program: string, input: readonly string[], signal: AbortSignal): AsyncGenerator<Buffer> {
  signal.throwIfAborted();
  const child = spawn(program, ["-hide_banner", "-nostdin", "-loglevel", "error", ...input,
    "-map", "0:v:0", "-an", "-c:v", "mjpeg", "-threads", "1", "-q:v", "5", "-flush_packets", "1",
    "-f", "mpjpeg", "-boundary_tag", "atframe", "pipe:1"], { windowsHide: true, signal, stdio: ["ignore", "pipe", "pipe"] });
  let fault: unknown;
  const closed = new Promise<number | null>(resolve => {
    child.on("error", error => { fault = error; });
    child.once("close", resolve);
  });
  child.stderr.resume();
  try {
    yield* readCameraFrames(child.stdout);
    const code = await closed;
    signal.throwIfAborted();
    if (fault || code !== 0) throw fault ?? new Error("FFmpeg capture exited");
  } finally {
    if (child.exitCode === null && !child.killed) child.kill();
    await closed;
  }
}

export class DirectShowCameraSource implements CameraSource {
  constructor(private readonly program: string) {}

  async list(signal: AbortSignal): Promise<readonly CameraDevice[]> {
    const args = ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"];
    let stderr: string;
    try {
      ({ stderr } = await promisify(execFile)(this.program, args, { windowsHide: true, signal, timeout: 3000, maxBuffer: 256 * 1024 }));
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof Error) || !("stderr" in error) || typeof error.stderr !== "string"
        || !/\[dshow [^\]]+\]/.test(error.stderr) || !/Error opening input.*dummy/i.test(error.stderr)) throw error;
      stderr = error.stderr;
    }
    return directShowDevices(stderr);
  }

  frames(key: string, signal: AbortSignal): AsyncIterable<Buffer> {
    return ffmpegFrames(this.program, ["-f", "dshow", "-i", "video=" + key], signal);
  }
}
