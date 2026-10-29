import * as ts from "typescript/unstable/ast";
import { TypeFlags, SignatureKind, SymbolFlags } from "typescript/unstable/sync";
import { relative } from "node:path";
import { openErrorBoundaries } from "./open-error-boundaries.mjs";

const modelFiles = /^(?:contracts\/src\/(?:journal|device-results|device-observation)\.ts|shared-service\/src\/(?:ports\/(?:device|platform)\.ts|infrastructure\/(?:platform\/|persistence\/(?:candidate-file|file-verification|journal-writer)\.ts|device\/(?:at1-device-port|at1-frame-handlers|at1-error-codes)\.ts|simulation\/simulated-(?:pico|byte-transport)\.ts)|application\/tasks\/(?:local-task-runner|uv-task-executor)\.ts))/;

export function errorBoundaryName(node, source) {
  const names = [];
  for (let current = node; current && current !== source; current = current.parent) {
    if (current.name && (ts.isIdentifier(current.name) || ts.isStringLiteral(current.name))) names.unshift(current.name.text);
    else if (ts.isConstructorDeclaration(current)) names.unshift("constructor");
  }
  return names.join(".");
}

function hasOpenString(type, checker, seen = new Set()) {
  if (!type || seen.has(type.id)) return false;
  seen.add(type.id);
  if (type.flags & (TypeFlags.String | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TemplateLiteral | TypeFlags.StringMapping)) return true;
  if (type.isTypeParameter()) {
    const constraint = checker.getBaseConstraintOfType(type);
    return !constraint || hasOpenString(constraint, checker, seen);
  }
  if (type.flags & TypeFlags.StringLiteral) return !(type.flags & TypeFlags.EnumLiteral);
  if (type.isUnionType() || type.isIntersectionType()) return type.getTypes().some(item => hasOpenString(item, checker, seen));
  if (type.isTypeReference()) {
    const arguments_ = checker.getTypeArguments(type);
    if (arguments_.length) return arguments_.some(item => hasOpenString(item, checker, seen));
  }
  return !(type.flags & (TypeFlags.EnumLiteral | TypeFlags.NumberLike | TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never));
}

export function inspectErrorBoundaries(source, checker, path) {
  if (!/^(?:contracts|shared-service|dsh)\/src\//.test(path)) return [];
  const violations = [];
  const allowances = openErrorBoundaries[path] ?? {};
  const model = modelFiles.test(path);
  function report(node, message) {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    violations.push(`${path}:${line + 1}:${character + 1}: ${message}`);
  }
  function objectMemberLiterals(node, field, seen) {
    if (!node || seen.has(node)) return [];
    seen.add(node);
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return objectMemberLiterals(node.expression, field, seen);
    if (ts.isObjectLiteralExpression(node)) return node.properties.flatMap(property =>
      ts.isPropertyAssignment(property) && property.name.getText().replaceAll('"', "").replaceAll("'", "") === field
        ? fixedLiterals(property.initializer, seen) : []);
    if (ts.isIdentifier(node)) {
      let symbol = checker.getSymbolAtLocation(node);
      if (symbol?.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      return (symbol?.declarations ?? []).flatMap(handle => {
        const declaration = handle.resolve();
        return declaration && !declaration.getSourceFile().isDeclarationFile && ts.isVariableDeclaration(declaration)
          ? objectMemberLiterals(declaration.initializer, field, seen) : [];
      });
    }
    return [];
  }
  function fixedLiterals(node, seen = new Set()) {
    if (!node || seen.has(node)) return [];
    seen.add(node);
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node];
    if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) return fixedLiterals(node.expression, seen);
    if (ts.isConditionalExpression(node)) return [...fixedLiterals(node.whenTrue, seen), ...fixedLiterals(node.whenFalse, seen)];
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(node.operatorToken.kind)) {
      return [...fixedLiterals(node.left, seen), ...fixedLiterals(node.right, seen)];
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const field = ts.isPropertyAccessExpression(node) ? node.name.text
        : ts.isStringLiteral(node.argumentExpression) ? node.argumentExpression.text : undefined;
      const values = field === undefined ? [] : objectMemberLiterals(node.expression, field, seen);
      if (values.length) return values;
    }
    if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      let symbol = checker.getSymbolAtLocation(ts.isPropertyAccessExpression(node) ? node.name : node);
      if (symbol?.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      return (symbol?.declarations ?? []).flatMap(handle => {
        const declaration = handle.resolve();
        const file = declaration?.getSourceFile();
        return file && !file.isDeclarationFile && (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration))
          ? fixedLiterals(declaration.initializer, seen) : [];
      });
    }
    return [];
  }
  function isGenericJson(node) {
    if (!ts.isObjectLiteralExpression(node.parent)) return false;
    const context = checker.getContextualType(node.parent);
    return (context?.isUnionType() ? context.getTypes() : context ? [context] : [])
      .some(type => checker.getIndexInfosOfType(type).length > 0);
  }
  function hasErrorOwner(node) {
    for (let owner = node; owner && owner !== source; owner = owner.parent) {
      if (owner.name && /(?:Error|Fault|Failure|Issue|Rejection|Blocked|reject|fail|invalidate)/i.test(owner.name.getText())) return true;
      if (ts.isTypeAliasDeclaration(owner) || ts.isInterfaceDeclaration(owner)) {
        const type = checker.getTypeAtLocation(owner);
        if ((type.isUnionType() ? type.getTypes() : [type]).some(variant =>
          ["code", "error_code", "fault_code"].some(field => checker.getPropertyOfType(variant, field)))) return true;
      }
      if ((ts.isTypeLiteralNode(owner) || ts.isObjectLiteralExpression(owner))
        && (owner.members ?? owner.properties).some(member => member.name && /^(?:code|error_code|fault_code)$/.test(member.name.getText().replaceAll('"', "")))) return true;
    }
    return false;
  }
  function isFixedCode(node) {
    const type = checker.getTypeAtLocation(node);
    const types = type.isUnionType() ? type.getTypes() : [type];
    return types.some(item => (item.flags & TypeFlags.StringLiteral) && !(item.flags & TypeFlags.EnumLiteral))
      || fixedLiterals(node).length > 0;
  }
  function isOperationPayload(type) {
    const variants = (type?.isUnionType() ? type.getTypes() : type ? [type] : [])
      .filter(variant => !(variant.flags & (TypeFlags.Null | TypeFlags.Undefined)));
    return variants.length > 0 && variants.every(variant =>
      checker.getSignaturesOfType(variant, SignatureKind.Call).length > 0
      || checker.getPropertyOfType(variant, "kind") || checker.getPropertyOfType(variant, "op") || checker.getPropertyOfType(variant, "operation"));
  }
  function inspectDerivedFields(node, type) {
    const variants = type?.isUnionType() ? type.getTypes() : type ? [type] : [];
    const errorType = variants.some(variant => ["code", "error_code", "fault_code"].some(field => checker.getPropertyOfType(variant, field)));
    const fields = model || hasErrorOwner(node) || errorType ? ["code", "error_code", "fault_code", "reason", "operation", "phase"] : ["code", "error_code", "fault_code"];
    const reported = new Set();
    for (const variant of variants) {
      for (const field of fields) {
        const property = checker.getPropertyOfType(variant, field);
        if (!property || reported.has(field)) continue;
        const ownDeclaration = (property.declarations ?? []).some(handle => {
          const declaration = handle.resolve();
          return declaration?.getSourceFile() === source && declaration.pos >= node.pos && declaration.end <= node.end;
        });
        if (ownDeclaration) continue;
        const key = `${errorBoundaryName(node, source)}.${field}`;
        const fieldType = checker.getTypeOfSymbolAtLocation(property, node);
        if (!allowances[key] && !(field === "operation" && isOperationPayload(fieldType)) && hasOpenString(fieldType, checker)) {
          report(node, `derived error boundary requires a finite type or reviewed allowance: ${key}`);
          reported.add(field);
        }
      }
    }
  }
  function inspect(node) {
    const declaration = ts.isParameterDeclaration(node) || ts.isPropertySignatureDeclaration(node)
      || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node);
    const name = node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
    const field = /^(?:code|error_code|fault_code)$/.test(name ?? "") || ((model || hasErrorOwner(node)) && /^(?:reason|operation|phase)$/.test(name ?? ""));
    const key = declaration ? errorBoundaryName(node, source) : undefined;
    if (ts.isTypeAliasDeclaration(node)) inspectDerivedFields(node, checker.getTypeAtLocation(node));
    if (ts.isVariableDeclaration(node)) {
      const type = checker.getTypeAtLocation(node);
      const schema = checker.getPropertyOfType(type, "static");
      if (schema) inspectDerivedFields(node, checker.getTypeOfSymbolAtLocation(schema, node));
    }
    const type = declaration ? checker.getTypeAtLocation(node) : undefined;
    const operationPayload = name === "operation" && isOperationPayload(type);
    if (declaration && field && !operationPayload && !allowances[key] && hasOpenString(type, checker)) {
      report(node, `internal error boundary must use enum members: ${key}`);
    }
    if (declaration && name === "blocked" && path === "shared-service/src/application/service-application.ts"
      && hasOpenString(checker.getTypeAtLocation(node), checker)) {
      const type = checker.getTypeAtLocation(node);
      const value = type.isTypeReference() ? checker.getTypeArguments(type)[1] : undefined;
      if (hasOpenString(value, checker)) report(node, "blocked values must retain the finite failure union");
    }
    if (name === "drive" && path === "shared-service/src/application/service-task-drivers.ts") {
      const signatures = checker.getSignaturesOfType(checker.getTypeAtLocation(node), SignatureKind.Call);
      if (signatures.some(signature => hasOpenString(checker.getReturnTypeOfSignature(signature), checker))) {
        report(node, "drive must retain the finite failure return union");
      }
    }
    if (ts.isPropertyAssignment(node)) {
      const property = node.name.getText(source).replaceAll('"', "");
      if (!isGenericJson(node) && (/^(?:code|error_code|fault_code)$/.test(property) || ((model || hasErrorOwner(node)) && /^(?:reason|operation|phase)$/.test(property)))) {
        const diagnostic = !/^(?:code|error_code|fault_code)$/.test(property) && allowances[errorBoundaryName(node, source)];
        if (!diagnostic && isFixedCode(node.initializer)) {
          report(node.initializer, "internal error category literal must reference an enum member");
        } else {
          const schema = checker.getTypeAtLocation(node.initializer);
          const value = checker.getPropertyOfType(schema, "static");
          if (value && !allowances[errorBoundaryName(node, source)]
            && hasOpenString(checker.getTypeOfSymbolAtLocation(value, node), checker)) {
            report(node.initializer, `open error Schema requires a reviewed boundary: ${errorBoundaryName(node, source)}`);
          }
        }
      }
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const signature = checker.getResolvedSignature(node);
      const target = signature?.declaration?.resolve();
      if (target?.parameters) {
        node.arguments?.forEach((argument, index) => {
          const parameter = target.parameters[index];
          const parameterName = parameter?.name && ts.isIdentifier(parameter.name) ? parameter.name.text : undefined;
          const category = /^(?:code|error_code|fault_code)$/.test(parameterName ?? "")
            || ((model || hasErrorOwner(target)) && /^(?:reason|operation|phase)$/.test(parameterName ?? ""));
          const targetSource = target.getSourceFile();
          const targetPath = targetSource === source ? path : relative(process.cwd(), targetSource.fileName).replaceAll("\\", "/");
          const diagnostic = !/^(?:code|error_code|fault_code)$/.test(parameterName ?? "")
            && openErrorBoundaries[targetPath]?.[errorBoundaryName(parameter, targetSource)];
          if (category && !diagnostic && isFixedCode(argument)) {
            report(argument, "internal error argument must reference an enum member");
          }
        });
      }
    }
    node.forEachChild(inspect);
  }
  inspect(source);
  return violations;
}
