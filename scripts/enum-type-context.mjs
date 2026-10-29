import * as ts from "typescript/unstable/ast";
import { TypeFlags } from "typescript/unstable/sync";

export function enumTypes(type) {
  if (!type) return [];
  if (type.isUnionType()) return type.getTypes().flatMap(enumTypes);
  return type.flags & TypeFlags.EnumLiteral ? [type] : [];
}

export function collectEnumContexts(source, checker) {
  const contexts = new Map();
  const visited = new Map();
  const returnCalls = [];
  const unwrap = node => ts.isAsExpression(node) || ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;
  function eachElement(expression, type, column) {
    const array = unwrap(expression);
    if (!ts.isArrayLiteralExpression(array)) return;
    for (const element of array.elements) {
      const row = unwrap(element);
      constrain(column !== undefined && ts.isArrayLiteralExpression(row) ? row.elements[column] : element, type);
    }
  }
  const parts = type => type?.isUnionType() ? type.getTypes() : type ? [type] : [];
  const propertyType = (type, name, node) => {
    const symbol = checker.getPropertyOfType(type, name);
    return symbol && checker.getTypeOfSymbolAtLocation(symbol, node);
  };
  const literalValue = node => {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
    if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isPropertyAccessExpression(node)) return checker.getConstantValue(node);
    return undefined;
  };
  function constrain(node, type) {
    if (!node || !type) return;
    const seen = visited.get(node) ?? new Set();
    if (seen.has(type.id)) return;
    seen.add(type.id);
    visited.set(node, seen);
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node)) {
      const types = contexts.get(node) ?? [];
      types.push(type);
      contexts.set(node, types);
    } else if (ts.isAsExpression(node) || ts.isParenthesizedExpression(node) || ts.isSatisfiesExpression(node)) {
      constrain(node.expression, type);
    } else if (ts.isIdentifier(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent) ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
      for (const handle of symbol?.declarations ?? []) {
        const declaration = handle.resolve();
        if (declaration?.getSourceFile() !== source) continue;
        if (ts.isVariableDeclaration(declaration)) {
          constrain(declaration.initializer, type);
          const loop = declaration.parent?.parent;
          if (loop && ts.isForOfStatement(loop)) eachElement(loop.expression, type);
        } else if (ts.isParameterDeclaration(declaration)) {
          const fn = declaration.parent;
          const caller = returnCalls.findLast(entry => entry.declaration === fn);
          if (caller) constrain(caller.node.arguments[fn.parameters.indexOf(declaration)], type);
          const call = fn.parent;
          if (call && ts.isCallExpression(call) && ts.isCallExpression(call.expression) && ts.isPropertyAccessExpression(call.expression.expression) && call.expression.expression.name.text === "each") {
            const data = call.expression.arguments[0];
            if (data) eachElement(data, type, fn.parameters.length > 1 ? fn.parameters.indexOf(declaration) : undefined);
          }
        }
      }
    } else if (ts.isCallExpression(node)) {
      const declaration = checker.getResolvedSignature(node)?.declaration?.resolve();
      if (declaration?.getSourceFile() === source && declaration.body) {
        returnCalls.push({ declaration, node });
        function returns(child) {
          if (ts.isReturnStatement(child)) constrain(child.expression, type);
          else if (child === declaration.body || !(ts.isFunctionDeclaration(child) || ts.isFunctionExpression(child) || ts.isArrowFunction(child) || ts.isMethodDeclaration(child))) child.forEachChild(returns);
        }
        if (ts.isBlock(declaration.body)) returns(declaration.body);
        else constrain(declaration.body, type);
        returnCalls.pop();
      }
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "map") {
        const callback = node.arguments[0];
        if (callback && ts.isArrowFunction(callback) && !ts.isBlock(callback.body)) {
          for (const variant of parts(type)) {
            if (variant.isTypeReference()) constrain(callback.body, checker.getTypeArguments(variant)[0]);
          }
        }
      }
    } else if (ts.isConditionalExpression(node)) {
      constrain(node.whenTrue, type);
      constrain(node.whenFalse, type);
    } else if (ts.isObjectLiteralExpression(node)) {
      let variants = parts(type);
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) continue;
        const value = literalValue(property.initializer);
        if (value === undefined) continue;
        const matching = variants.filter(variant => {
          const target = propertyType(variant, property.name.getText(source).replaceAll('"', ''), property);
          const literals = parts(target);
          return !literals.length || literals.some(item => !item.isLiteralType() || String(item.value) === String(value));
        });
        if (matching.length) variants = matching;
      }
      for (const property of node.properties) {
        if (ts.isSpreadAssignment(property)) {
          for (const variant of variants) constrain(property.expression, variant);
        } else if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
          const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
          for (const variant of variants) constrain(value, propertyType(variant, property.name.getText(source).replaceAll('"', ''), property));
        }
      }
    } else if (ts.isArrayLiteralExpression(node)) {
      for (const variant of parts(type)) {
        if (!variant.isTypeReference()) continue;
        const arguments_ = checker.getTypeArguments(variant);
        node.elements.forEach((element, index) => {
          if (ts.isSpreadElement(element)) constrain(element.expression, variant);
          else constrain(element, checker.isTupleType(variant) ? arguments_[index] : arguments_[0]);
        });
      }
    }
  }
  function inspect(node) {
    if (ts.isStringLiteral(node) || ts.isNumericLiteral(node) || ts.isIdentifier(node) || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node) || ts.isAsExpression(node)) {
      constrain(node, checker.getContextualType(node));
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const signature = checker.getResolvedSignature(node);
      if (signature) node.arguments?.forEach((argument, index) => constrain(argument, checker.getParameterType(signature, index)));
    }
    node.forEachChild(inspect);
  }
  inspect(source);
  return contexts;
}
