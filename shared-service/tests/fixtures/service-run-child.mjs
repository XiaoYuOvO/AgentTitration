import { pathToFileURL } from "node:url";
process.on("message", signal => {
  if (signal === "SIGINT" || signal === "SIGTERM") process.emit(signal);
});
const { runCli } = await import(pathToFileURL(process.argv[2]).href);
process.exitCode = await runCli(process.argv.slice(3));
process.disconnect();
