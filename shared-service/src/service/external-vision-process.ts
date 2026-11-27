import { stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import type { ServiceConfig } from "../../../contracts/src/service-config.js";

type VisionConfig = ServiceConfig["vision"];

export class ExternalVisionProcess {
  private starting: Promise<never> | undefined;

  constructor(private readonly configuration: VisionConfig, private readonly runtime_directory: string) {}

  async available(): Promise<boolean> {
    const { executable, working_directory } = this.configuration;
    if (!executable) return false;
    const program = resolve(this.runtime_directory, executable);
    const cwd = working_directory === null ? dirname(program) : resolve(this.runtime_directory, working_directory);
    try { return (await stat(program)).isFile() && (await stat(cwd)).isDirectory(); }
    catch { return false; }
  }

  start(): Promise<never> | undefined {
    const { executable, working_directory, args } = this.configuration;
    if (executable === null) return;
    if (this.starting) return this.starting;
    const program = resolve(this.runtime_directory, executable);
    const child = spawn(program, [...args], {
      cwd: working_directory === null ? dirname(program) : resolve(this.runtime_directory, working_directory),
      env: { ...process.env, AGENT_TITRATION_RUNTIME_DIRECTORY: this.runtime_directory },
      stdio: "ignore",
      detached: true,
      windowsHide: false,
    });
    const exited = new Promise<never>((_resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(new Error("Vision process exited before connecting.")));
    });
    this.starting = exited;
    const reset = () => { if (this.starting === exited) this.starting = undefined; };
    void exited.catch(reset);
    child.unref();
    return exited;
  }
}
