import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

const roots = ['docs', 'shared-service/docs', 'dsh/docs', 'firmware/docs'];
const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...roots], { encoding: 'utf8' });
const sources = listed.split('\0').filter(file => file.endsWith('.md') && existsSync(file));
const documents = new Map();

function document(file) {
  const path = resolve(file);
  if (documents.has(path)) return documents.get(path);
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  const headings = new Set();
  let fence = '';
  const prose = lines.map(line => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = '';
      return '';
    }
    if (marker) { fence = marker[1]; return ''; }
    const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      const base = heading[1].toLowerCase().replace(/[\p{P}\p{S}]/gu, c => c === '-' || c === '_' ? c : '').replace(/ /g, '-');
      let anchor = base;
      for (let i = 1; headings.has(anchor); i++) anchor = `${base}-${i}`;
      headings.add(anchor);
    }
    const text = line.replace(/(`+).*?\1/g, '');
    for (const anchor of text.matchAll(/<a\s+(?:id|name)=["']([^"']+)["']/gi)) headings.add(anchor[1]);
    return text;
  });
  const result = { prose, headings };
  documents.set(path, result);
  return result;
}

function problem(file, link) {
  if (/^(?:https?:|mailto:)/i.test(link)) return;
  const [rawPath, rawAnchor] = link.split('#');
  const path = decodeURIComponent(rawPath);
  if (isAbsolute(path) || /^\w+:/.test(path)) return '需要仓库相对路径';
  const target = path ? resolve(dirname(file), path) : resolve(file);
  if (relative('.', target).split(/[\\/]/)[0] === '..' || !existsSync(target)) return '目标未找到';
  if (rawAnchor && target.endsWith('.md')) {
    const anchor = decodeURIComponent(rawAnchor);
    const doc = document(target), line = /^L(\d+)(?:-L(\d+))?$/.exec(anchor);
    if (line && +line[1] > 0 && +(line[2] ?? line[1]) <= doc.prose.length && +(line[2] ?? line[1]) >= +line[1]) return;
    if (!doc.headings.has(anchor)) return '锚点未找到';
  }
}

let failures = 0;
for (const file of sources) {
  for (const [index, line] of document(file).prose.entries()) {
    for (const match of line.matchAll(/\]\(\s*(?:<([^>]+)>|([^\s)]+))\s*\)/g)) {
      const link = match[1] ?? match[2];
      let issue;
      try { issue = problem(file, link); }
      catch (error) { if (!(error instanceof URIError)) throw error; issue = '链接编码无效'; }
      if (issue) { console.error(`${file}:${index + 1} ${issue} ${link}`); failures++; }
    }
  }
}
console.log(`已检查 ${sources.length} 份文档，发现 ${failures} 个链接问题。`);
if (failures) process.exitCode = 1;
