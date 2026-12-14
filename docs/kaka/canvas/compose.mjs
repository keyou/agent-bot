import { readFileSync } from "node:fs";

const type = process.argv[2];
if (!["animal", "plant", "object"].includes(type)) {
  throw new Error("Usage: node compose.mjs animal|plant|object");
}

function read(name) {
  return readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n").trim();
}

const sections = read("briefs.md").split(/^## /m);
const brief = sections.find(section => section.startsWith(type + "\n"))?.slice(type.length).trim();
if (!brief) throw new Error(`Missing creative brief for ${type}`);

const template = read("prompt.md");
if (!template.includes("{{brief}}") || !template.includes("{{api}}")) {
  throw new Error("Expected {{brief}} and {{api}} in prompt.md");
}

process.stdout.write(template.replace("{{brief}}", () => brief).replace("{{api}}", () => read("api.md")) + "\n");
