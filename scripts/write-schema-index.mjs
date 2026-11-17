export async function writeSchemaIndex(file, schemas) {
  const entries = Object.entries(schemas);
  await file.writeFile('{\n  "schema_version": 1,\n  "schemas": {', "utf8");
  let separator = "\n";
  for (const [name, schema] of entries) {
    await file.writeFile(`${separator}    ${JSON.stringify(name)}: `, "utf8");
    await file.writeFile(JSON.stringify(schema, null, 2).replaceAll("\n", "\n    "), "utf8");
    separator = ",\n";
  }
  await file.writeFile(entries.length === 0 ? "}\n}\n" : "\n  }\n}\n", "utf8");
}
