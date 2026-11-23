import { glob } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { API } from "typescript/unstable/sync";
import * as ts from "typescript/unstable/ast";
import { inspectEnums } from "./enum-lint.mjs";
import { inspectErrorBoundaries } from "./error-boundary-lint.mjs";
import { packageImportCycles, packageImportViolation } from "./application-package-lint.mjs";

const normalize = (value) => value.replaceAll("\\", "/");
function permittedPrefixes(path) {
  if (path.startsWith("contracts/")) return ["contracts/"];
  if (path.startsWith("shared-service/src/domain/")) return ["contracts/", "shared-service/src/domain/"];
  if (path.startsWith("shared-service/src/application/")) {
    return ["contracts/", "shared-service/src/domain/", "shared-service/src/application/", "shared-service/src/ports/"];
  }
  if (path.startsWith("shared-service/src/ports/")) return ["contracts/", "shared-service/src/ports/"];
  return null;
}
function moduleSpecifier(node, source) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === "require")) {
    return node.arguments[0];
  }
  return undefined;
}

const violations = [];
const runtimeImports = new Map();
const roots = ["contracts/src/**/*.ts", "shared-service/src/**/*.ts", "shared-service/tests/**/*.ts", "tests/**/*.ts", "dsh/src/**/*.ts", "dsh/bundle/**/*.ts", "dsh/src/**/*.tsx", "dsh/tests/**/*.ts"];
const files = [];
for await (const file of glob(roots, { exclude: ["**/node_modules/**"] })) files.push(file);
const api = new API({ cwd: process.cwd() });
try {
  const snapshot = api.updateSnapshot({ openFiles: files.map((file) => resolve(file)) });
  try {
    for (const file of files) {
      const path = normalize(file);
      const absolute = resolve(file);
      const project = snapshot.getDefaultProjectForFile(absolute);
      const source = project?.program.getSourceFile(absolute);
      if (!source) throw new Error(`Source AST unavailable: ${path}`);
      const permitted = permittedPrefixes(path);
      const dependencies = new Set();
      runtimeImports.set(path.replace(/\.tsx?$/, ".js"), dependencies);
      function inspect(node) {
        if (node.kind === ts.SyntaxKind.AnyKeyword) violations.push(`${path}: explicit any`);
        const specifier = moduleSpecifier(node, source);
        if (specifier && ts.isStringLiteral(specifier)) {
          const imported = specifier.text;
          if (imported.startsWith(".")) {
            const target = normalize(relative(process.cwd(), resolve(dirname(file), imported)));
            if (permitted && !permitted.some((prefix) => target.startsWith(prefix))) {
              violations.push(`${path}: dependency boundary -> ${imported}`);
            }
            const packageViolation = packageImportViolation(path, target);
            if (packageViolation) violations.push(packageViolation);
            if ((ts.isImportDeclaration(node) && node.importClause?.phaseModifier !== ts.SyntaxKind.TypeKeyword)
              || (ts.isExportDeclaration(node) && !node.isTypeOnly)) dependencies.add(target);
            if (!/\.(?:js|mjs|json)$/.test(imported)) violations.push(`${path}: explicit ESM extension required -> ${imported}`);
          } else if (permitted && !path.startsWith("contracts/")) {
            violations.push(`${path}: external dependency -> ${imported}`);
          } else if (path.startsWith("contracts/") && !["@sinclair/typebox", "ajv", "ajv-formats"].includes(imported)) {
            violations.push(`${path}: contract dependency -> ${imported}`);
          }
          if (path.startsWith("dsh/src/client/") && (imported.startsWith("node:") || imported === "serialport" || imported === "koffi")) {
            violations.push(`${path}: Node dependency in browser -> ${imported}`);
          }
        }
        node.forEachChild(inspect);
      }
      inspect(source);
      violations.push(...inspectEnums(source, project.checker, path));
      violations.push(...inspectErrorBoundaries(source, project.checker, path));
    }
  } finally {
    snapshot.dispose();
  }
} finally {
  api.close();
}
violations.push(...packageImportCycles(runtimeImports));
if (violations.length) {
  for (const violation of violations) console.error(violation);
  process.exitCode = 1;
} else {
  console.log("Source types, enum members and dependency boundaries passed.");
}
