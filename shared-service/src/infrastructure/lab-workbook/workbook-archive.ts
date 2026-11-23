import { Readable } from "node:stream";
import JSZip from "jszip";
import { SaxesParser } from "saxes";

const maxExpandedBytes = 64 * 1024 * 1024;

function xmlReader() {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => { throw new Error("工作簿包含文档类型声明。"); });
  parser.on("opentag", tag => {
    if (tag.local === "Relationship" && tag.attributes.TargetMode?.value.toLowerCase() === "external") throw new Error("工作簿包含外部链接。");
    if (tag.local === "externalReference") throw new Error("工作簿包含外部引用。");
    if (tag.local === "mergeCell") throw new Error("固定数据表包含合并单元格。");
  });
  return parser;
}

export async function checkWorkbookArchive(bytes: Uint8Array, limit = maxExpandedBytes) {
  const zip = await JSZip.loadAsync(bytes);
  let total = 0;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue;
    const parser = /\.(xml|rels)$/i.test(entry.name) ? xmlReader() : undefined;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for await (const chunk of new Readable().wrap(entry.nodeStream())) {
      total += chunk.length;
      if (total > limit) throw new Error("工作簿解压后超过字节上限。");
      if (parser) parser.write(decoder.decode(chunk, { stream: true }));
    }
    if (parser) parser.write(decoder.decode()).close();
  }
}
