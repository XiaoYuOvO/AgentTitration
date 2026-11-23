import { rolldown } from "rolldown";
import { cp, mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const declarations = join(root, "dist/dsh/src/client");
await mkdir(declarations, { recursive: true });
await cp(join(root, "artifacts/client/dsh/src/client"), declarations, { recursive: true,
  filter: async path => (await stat(path)).isDirectory() || path.endsWith(".d.ts") });
const bundle = await rolldown({
  cwd: root, input: "artifacts/client/dsh/src/client/index.js", platform: "browser",
  external: ["react", "react/jsx-runtime"],
});
try {
  await bundle.write({
    file: "dist/dsh/client.js", format: "cjs", minify: true,
    banner: 'window.__ModuleLoader__.load({ id: "agent-titration", factory: function(require) { var module = {exports: {}}; var exports = module.exports;',
    footer: "return module.exports; }});",
  });
} finally { await bundle.close(); }
