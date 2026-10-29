import type { Node, SourceFile } from "typescript/unstable/ast";
import type { TypeChecker } from "typescript/unstable/sync";
export function errorBoundaryName(node: Node, source: SourceFile): string;
export function inspectErrorBoundaries(source: SourceFile, checker: TypeChecker, path: string): string[];
