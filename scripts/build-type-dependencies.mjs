import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as ast from 'typescript/unstable/ast';
import { API, SymbolFlags } from 'typescript/unstable/sync';

const sourceRoots = ['shared-service/src', 'contracts/src', 'dsh/src/mcp'];
const files = sourceRoots.flatMap(root => fs.readdirSync(root, { recursive: true })
  .filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))
  .map(file => `${root}/${file.replaceAll('\\', '/')}`)).sort();
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const api = new API({ cwd: process.cwd() });
const snapshot = api.updateSnapshot({ openProjects: [path.resolve('tsconfig.json')] });
const { checker, program } = snapshot.getProjects()[0];
const symbolsByDeclaration = new Map();
const entries = [];
const relations = new Map();
function kindOf(declaration) {
  if (ast.isClassDeclaration(declaration)) return declaration.modifiers?.some(modifier => modifier.kind === ast.SyntaxKind.AbstractKeyword) ? 'abstract' : 'class';
  if (ast.isInterfaceDeclaration(declaration)) return 'interface';
  if (ast.isTypeAliasDeclaration(declaration)) return 'alias';
  if (ast.isEnumDeclaration(declaration)) return 'enum';
  return null;
}
try {
  for (const file of files) {
    const absolute = path.resolve(file).replaceAll('\\', '/');
    const source = program.getSourceFile(absolute);
    if (!source) throw new Error(`Missing source ${file}`);
    const text = fs.readFileSync(file, 'utf8');
    function collect(declaration) {
      const kind = kindOf(declaration);
      if (kind && declaration.name) {
        const start = declaration.name.pos;
        const line = text.slice(0, start).split('\n').length;
        const exported = declaration.parent === source && declaration.modifiers?.some(modifier => modifier.kind === ast.SyntaxKind.ExportKeyword);
        const entry = { id: `type-${entries.length}`, name: declaration.name.text, kind, file, line, group: path.posix.dirname(file), ...(exported ? { exported:true } : {}) };
        const item = { entry, declaration };
        entries.push(item);
        symbolsByDeclaration.set(`${absolute.toLowerCase()}/${declaration.index}`, entry);
      }
      ast.visitEachChild(declaration, collect);
      return declaration;
    }
    ast.visitEachChild(source, collect);
  }
  const references = [];
  for (const { declaration, entry } of entries) {
    const add = (node, kind) => {
      const name = ast.isPropertyAccessExpression(node) ? node.name : ast.isQualifiedName(node) ? node.right : node;
      references.push({ node: name, from: entry, kind });
    };
    for (const heritage of declaration.heritageClauses ?? []) {
      for (const base of heritage.types) add(base.expression, heritage.token === ast.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements');
    }
    function visit(node) {
      if (node !== declaration && kindOf(node) && node.name) return node;
      if (ast.isNewExpression(node)) add(node.expression, 'constructs');
      if (ast.isTypeReferenceNode(node)) add(node.typeName, 'references');
      if (ast.isTypeQueryNode(node)) add(node.exprName, 'references');
      if (ast.isPropertyAccessExpression(node) && ast.isIdentifier(node.expression)) add(node.expression, 'enum-value');
      ast.visitEachChild(node, visit);
      return node;
    }
    ast.visitEachChild(declaration, visit);
  }
  for (let start = 0; start < references.length; start += 1000) {
    const batch = references.slice(start, start + 1000);
    const symbols = checker.getSymbolAtLocation(batch.map(ref => ref.node));
    for (const [index, ref] of batch.entries()) {
      let symbol = symbols[index];
      if (symbol && symbol.flags & SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
      const resolved = symbol?.declarations?.map(handle => symbolsByDeclaration.get(`${handle.path.toLowerCase()}/${handle.index}`)).filter(Boolean) ?? [];
      for (const to of resolved) {
        if (to.id === ref.from.id || ref.kind === 'enum-value' && to.kind !== 'enum') continue;
        const edge = { from: ref.from.id, to: to.id, kind: ref.kind };
        relations.set(`${edge.from}/${edge.to}/${edge.kind}`, edge);
      }
    }
  }
} finally {
  snapshot[Symbol.dispose]();
  api.close();
}
const nodes = entries.map(item => item.entry);
const edges = [...relations.values()];
const groups = Array.from(Map.groupBy(nodes, node => node.group), ([directory, items]) => ({ directory, count: items.length }));
const counts = Object.fromEntries([...Map.groupBy(nodes, node => node.kind)].map(([kind, items]) => [kind, items.length]));
const edgeCounts = Object.fromEntries([...Map.groupBy(edges, edge => edge.kind)].map(([kind, items]) => [kind, items.length]));
const output = 'artifacts/full-type-dependencies.json';
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify({ revision, nodes, edges, groups, counts, edgeCounts, scannedFiles: files.length }));
console.log(JSON.stringify({ output, files:files.length, nodes:nodes.length, edges:edges.length, counts, edgeCounts }));
