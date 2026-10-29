import { relative } from "node:path";
import { builtinRules } from "eslint/use-at-your-own-risk";
export { default as parser } from "@typescript-eslint/parser";
export { ESLint } from "eslint";

const complexity = builtinRules.get("complexity");
const functionKinds = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function functionName(node, source) {
  if (node.id) return node.id.name;
  const parent = node.parent;
  if (parent.type === "VariableDeclarator") return source.getText(parent.id);
  if (parent.type === "MethodDefinition" || parent.type === "Property") return source.getText(parent.key);
  if (parent.type === "CallExpression") {
    const first = parent.arguments[0];
    const event = first?.type === "Literal" ? JSON.stringify(first.value) : "";
    return `${source.getText(parent.callee)}(${event})/arg${parent.arguments.indexOf(node)}`;
  }
  return `<${node.type}>`;
}
export function functionIdentity(node, source) {
  const parts = [];
  for (let current = node; current; current = current.parent) {
    if (functionKinds.has(current.type)) parts.unshift(functionName(current, source));
    if (current.type === "ClassDeclaration" && current.id) parts.unshift(current.id.name);
  }
  return parts.join("/");
}
export function cappedComplexity(allowances) {
  return {
    meta: { ...complexity.meta, messages: { ...complexity.meta.messages,
      stale: "Remove unused complexity allowance: {{identity}}.",
      duplicate: "Complexity allowance matches multiple functions: {{identity}}.",
    } },
    create(context) {
      const path = relative(context.cwd, context.filename).replaceAll("\\", "/");
      const entries = allowances[path] ?? {}, used = new Set();
      const wrapped = Object.create(context, { report: { value(descriptor) {
        const identity = functionIdentity(descriptor.node, context.sourceCode);
        if (!Object.hasOwn(entries, identity)) return context.report(descriptor);
        const allowance = entries[identity];
        if (used.has(identity)) context.report({ node: descriptor.node, messageId: "duplicate", data: { identity } });
        used.add(identity);
        if (Number(descriptor.data.complexity) > allowance.max) context.report(descriptor);
      } } });
      const listeners = complexity.create(wrapped);
      return { ...listeners, "Program:exit"(node) {
        for (const identity of Object.keys(entries)) {
          if (!used.has(identity)) context.report({ node, messageId: "stale", data: { identity } });
        }
      } };
    },
  };
}
