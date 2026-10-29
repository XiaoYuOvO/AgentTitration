import * as ts from "typescript/unstable/ast";
import { collectEnumContexts, enumTypes } from "./enum-type-context.mjs";

function assertionExpected(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression) &&
        /^(?:toEqual|toStrictEqual|toMatchObject|toBe|toContain|toContainEqual|toMatch|toThrow|toThrowError|toHaveProperty|toHaveBeenCalledWith|toHaveBeenLastCalledWith|toHaveBeenNthCalledWith)$/.test(parent.expression.name.text) &&
        parent.arguments.some(argument => node.pos >= argument.pos && node.end <= argument.end)) return true;
    if (ts.isCallExpression(parent) && !/^expect\.(?:objectContaining|arrayContaining)$/.test(parent.expression.getText())) return false;
    if (ts.isExpressionStatement(parent) || ts.isVariableDeclaration(parent)) break;
  }
  return false;
}

function schemaInputs(node, checker, seen = new Set()) {
  if (!node || seen.has(node)) return [];
  seen.add(node);
  if (ts.isStringLiteral(node)) return [node];
  if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node)) return schemaInputs(node.expression, checker, seen);
  if (ts.isArrayLiteralExpression(node)) return node.elements.flatMap(element => schemaInputs(element, checker, seen));
  if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap(property => ts.isPropertyAssignment(property) ? schemaInputs(property.initializer, checker, seen) : []);
  if (ts.isIdentifier(node)) {
    return (checker.getSymbolAtLocation(node)?.declarations ?? []).flatMap(handle => {
      const declaration = handle.resolve();
      if (declaration && ts.isVariableDeclaration(declaration)) return schemaInputs(declaration.initializer, checker, seen);
      if (declaration && ts.isParameterDeclaration(declaration)) {
        const callback = declaration.parent;
        const call = callback.parent;
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === "map") {
          return schemaInputs(call.expression.expression, checker, seen);
        }
      }
      return [];
    });
  }
  return [];
}

function fixedFormatLiteral(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (ts.isPropertyAssignment(parent)) {
      const field = parent.name.getText();
      return /^(?:host|api_version|protocol_version|schema_version)$/.test(field) ||
        (node.text === "0" && /^(?:requested_steps|used_steps|reserved_steps)$/.test(field));
    }
    if (ts.isVariableDeclaration(parent)) return /Version$/.test(parent.name.getText());
  }
  return false;
}

export function inspectEnums(source, checker, path) {
  const violations = [];
  const contexts = collectEnumContexts(source, checker);
  const testFile = /(?:^|\/)(?:tests|__tests__)\//.test(path) || /\.(?:test|spec)\.tsx?$/.test(path);
  function report(node, message) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push(`${path}:${line + 1}:${character + 1}: ${message}`);
  }
  const schemaStrings = new Set();
  function schemas(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.expression.getText(source) === "Type" && /^(?:Literal|Enum)$/.test(node.expression.name.text)) {
      for (const literal of schemaInputs(node.arguments[0], checker)) {
        if (literal.getSourceFile() === source && !fixedFormatLiteral(literal) && !(testFile && assertionExpected(literal))) schemaStrings.add(literal);
      }
    }
    node.forEachChild(schemas);
  }
  schemas(source);
  function inspect(node) {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
      const parent = node.parent;
      if (ts.isEnumMember(parent) || ts.isImportDeclaration(parent) || ts.isExportDeclaration(parent) ||
          ((ts.isPropertyAssignment(parent) || ts.isPropertySignatureDeclaration(parent)) && parent.name === node) ||
          (ts.isElementAccessExpression(parent) && parent.argumentExpression === node) ||
          (testFile && assertionExpected(node))) return;
      if (schemaStrings.has(node)) {
        report(node, `closed Schema literal must reference an enum member: ${JSON.stringify(node.text)}`);
      } else {
        const types = [...(contexts.get(node) ?? [])];
        if (ts.isBinaryExpression(parent)) types.push(checker.getTypeAtLocation(parent.left === node ? parent.right : parent.left));
        if (ts.isCaseClause(parent)) types.push(checker.getTypeAtLocation(parent.parent.parent.expression));
        const names = [...new Set(types.flatMap(enumTypes).filter(type => String(type.value) === node.text).map(type => checker.typeToString(type)))];
        if (names.length) report(node, `enum field literal must reference a member (${names.join(" | ")}): ${JSON.stringify(node.text)}`);
      }
    }
    node.forEachChild(inspect);
  }
  inspect(source);
  return violations;
}
