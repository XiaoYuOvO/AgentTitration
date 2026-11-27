import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WorkspaceTypertGenerator } from "@deepseek-ai/dsh-typert-generator";

const root = fileURLToPath(new URL("../", import.meta.url));
const artifacts = resolve(root, "artifacts");
await mkdir(artifacts, { recursive: true });
const stage = await mkdtemp(join(artifacts, "typert-"));
const project = join(stage, "packages/agent-titration");
const protocol = join(stage, "packages/protocol");
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const require = createRequire(import.meta.url);
const protocolRoot = dirname(require.resolve("@deepseek-ai/dsh-typert-protocol/package.json"));
const writeJson = (path, data) => writeFile(path, JSON.stringify(data, null, 2));
const options = { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, skipLibCheck: true,
  exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true, types: ["node"],
  paths: { "@deepseek-ai/dsh-typert-protocol": [join(protocol, "lib/types/index.d.ts")] } };

try {
  await mkdir(project, { recursive: true });
  await mkdir(protocol, { recursive: true });
  await cp(join(protocolRoot, "lib/types"), join(protocol, "lib/types"), { recursive: true });
  await cp(join(protocolRoot, "package.json"), join(protocol, "package.json"));
  await writeJson(join(protocol, "tsconfig.json"), { compilerOptions: options, include: ["lib/types/**/*.d.ts"] });
  for (const path of ["contracts/src", "dsh/src", "shared-service/src"]) {
    await cp(join(root, "dist", path), join(project, "src", path), { recursive: true,
      filter: async file => (await stat(file)).isDirectory() || file.endsWith(".d.ts") });
  }
  await cp(join(root, "dsh/src/remote"), join(project, "src/dsh/src/remote"), { recursive: true });
  const exports = { "./typert": manifest.exports["./typert"], "./remote": manifest.exports["./remote"] };
  for (const key of ["./panel-types", "./host-remote"]) {
    exports[key] = manifest.exports[key].types.replace("./dist/", "./lib/types/");
  }
  await writeJson(join(project, "package.json"), { name: manifest.name, type: manifest.type, exports, files: manifest.files });
  await writeJson(join(project, "tsconfig.json"), { compilerOptions: options, include: ["src/dsh/src/remote/*.ts"] });
  await writeJson(join(stage, "tsconfig.host.json"), { compilerOptions: options, files: [],
    references: [{ path: "./packages/protocol" }, { path: "./packages/agent-titration" }] });
  const [generated] = new WorkspaceTypertGenerator(stage).generate([manifest.name], ["host"]);
  assert.ok(generated?.remote, "生成器未发现现场数据 Remote 方法");
  const methods = ["query", "previewChanges", "commitChanges", "previewImport", "commitImport", "exportData", "listCameras", "cameraFrame", "saveCamera",
    "readCalibration", "moveCalibration", "saveCalibration", "publishCalibration", "settingsCalibration", "reconnectCalibration", "dispositionCalibration",
    "captureHole", "previewHoles", "commitHoles", "preflightPlan", "previewPlan", "queryPlans", "savePlan",
    "runOperationQuery", "runOperationSubmit", "readServiceConfig", "reloadServiceConfig"];
  for (const method of methods) {
    assert.ok(generated.remote.js.includes(manifest.name + "#labData/" + method), "缺少生成的方法：" + method);
  }
  const declarationMap = JSON.parse(generated.remote.dtsMap);
  declarationMap.sourcesContent = await Promise.all(declarationMap.sources.map(source => readFile(resolve(project, "lib", source), "utf8")));
  const lib = join(root, "lib");
  await mkdir(lib, { recursive: true });
  for (const [name, content] of [["typert.host.js", generated.js], ["typert.host.d.ts", generated.dts],
    ["typert.remote-client.js", generated.remote.js], ["typert.remote-client.d.ts", generated.remote.dts],
    ["typert.remote-client.d.ts.map", JSON.stringify(declarationMap)]]) {
    await writeFile(join(lib, name), content);
  }
  console.log("已生成 labData 的 " + methods.length + " 个 Remote 方法。");
} finally {
  assert.equal(dirname(stage), artifacts);
  assert.ok(basename(stage).startsWith("typert-") && !relative(artifacts, stage).includes(sep));
  await rm(stage, { recursive: true, force: true });
}
