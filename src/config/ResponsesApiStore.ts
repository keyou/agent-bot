import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse, stringify } from "yaml";
import { z } from "zod";
import { modelLabel, ResponsesModelCatalog } from "./ResponsesModelCatalog.js";

export function responsesUrl(value: string) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  const local = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username || url.password || url.search || url.hash) return;
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  if (url.pathname === "/") url.pathname = "/v1/responses";
  else if (!url.pathname.endsWith("/responses")) url.pathname += "/responses";
  return url.href;
}

const entry = z.object({
  id:z.uuid(), name:modelLabel.max(64), url:z.string().trim().max(2048).refine(url => !!responsesUrl(url)),
  models:z.array(modelLabel).max(64).default([]), apiKey:z.string().trim().max(4096).regex(/^[!-~]*$/).optional(),
}).strict();
const config = z.object({apis:z.array(entry).max(32)}).strict();
export const responsesApiChange = z.discriminatedUnion("action", [
  z.object({action:z.literal("test"), id:z.uuid(), model:modelLabel}).strict(),
  z.object({action:z.literal("refresh"), id:z.uuid()}).strict(),
  z.object({action:z.literal("remove"), id:z.uuid()}).strict(),
  entry.extend({action:z.literal("save"),id:z.uuid().optional()}),
]);
type ResponsesApi = z.infer<typeof entry>;
type Edit = Extract<z.infer<typeof responsesApiChange>,{action:"save"|"remove"}>;

export class ResponsesApiStore {
  private readonly file: string;
  private readonly catalog: ResponsesModelCatalog;
  private readonly checks = new Map<string,Map<string,{available:boolean; at:number}>>();
  private cached?: { text:string; apis:ResponsesApi[] };

  constructor(profilePath: string) {
    this.file = path.join(profilePath,"responses-apis.yaml");
    this.catalog = new ResponsesModelCatalog(path.join(profilePath,"data","responses-models"));
  }

  private read() {
    let text = "";
    try { text = fs.readFileSync(this.file,"utf8"); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    if (this.cached?.text === text) return this.cached.apis;
    const apis = text ? config.parse(parse(text)).apis : [];
    if (new Set(apis.map(api => api.id)).size !== apis.length) throw new Error("Duplicate Responses API ID");
    for (const api of apis) api.url = responsesUrl(api.url)!;
    for (const id of this.checks.keys()) {
      const previous = this.cached?.apis.find(item => item.id === id);
      const current = apis.find(item => item.id === id);
      if (!current || current.url !== previous?.url || current.apiKey !== previous.apiKey) this.checks.delete(id);
    }
    this.cached = {text,apis};
    return apis;
  }

  private merged(api:ResponsesApi) {
    const {models:discovered,stale} = this.catalog.read(api);
    const models = [...new Set([...api.models,...discovered.map(item => item.id)])];
    return {models,discovered,stale};
  }

  list() {
    return this.read().map(api => {
      const catalog = this.merged(api);
      const unavailable = new Set(catalog.discovered.filter(item => item.unavailable).map(item => item.id));
      // Missing from /models does not imply a manually added deployment cannot serve requests.
      for (const [model,check] of this.checks.get(api.id) ?? []) {
        if (Date.now()-check.at >= 600_000 || !catalog.models.includes(model)) continue;
        if (check.available) unavailable.delete(model);
        else unavailable.add(model);
      }
      return {id:api.id,name:api.name,url:api.url,manualModels:api.models,hasKey:!!api.apiKey,
        ...catalog,unavailable:[...unavailable]};
    });
  }

  recordCheck(id:string, revision:string, model:string, available:boolean) {
    const current = this.get(id);
    if (current?.revision !== revision || !current.models.includes(model)) return false;
    const checks = this.checks.get(id) ?? new Map();
    checks.set(model,{available,at:Date.now()});
    this.checks.set(id,checks);
    return true;
  }

  refresh(id:string) {
    const find = () => this.read().find(item => item.id === id);
    const api = find();
    return api && this.catalog.refresh(api,find);
  }

  get(id: string) {
    const api = this.read().find(item => item.id === id);
    if (api) return {...api,models:this.merged(api).models,revision:createHash("sha256").update(JSON.stringify(api)).digest("hex")};
  }

  retains(input:Edit,model:string) {
    if (input.action === "remove") return false;
    if (input.models.includes(model)) return true;
    const previous = this.read().find(item => item.id === input.id);
    return previous && previous.url === responsesUrl(input.url) && (!input.apiKey || previous.apiKey === input.apiKey)
      && this.catalog.read(previous).models.some(item => item.id === model);
  }

  change(input:Edit): string | undefined {
    const entries = this.read().slice();
    const index = entries.findIndex(item => item.id === input.id);
    const previous = entries[index];
    if (input.id && !previous) return "接口不存在，请重新打开设置。";
    if (input.action === "remove") entries.splice(index,1);
    else {
      if (entries.some(api => api.id !== input.id && api.name === input.name)) return "接口名称重复。";
      if (!previous && entries.length >= 32) return "最多添加 32 个接口。";
      const url = responsesUrl(input.url)!;
      if (!input.apiKey && previous?.apiKey && previous.url !== url) return "更换地址时请重新输入 API Key。";
      const api = {id:input.id ?? randomUUID(),name:input.name,url,models:[...new Set(input.models)],
        apiKey:input.apiKey || previous?.apiKey};
      if (previous) entries[index] = api;
      else entries.push(api);
    }
    fs.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
    const temporary = this.file + "." + randomUUID() + ".tmp";
    try {
      fs.writeFileSync(temporary,stringify({apis:entries}),{flag:"wx",mode:0o600,flush:true});
      fs.renameSync(temporary,this.file);
      if (previous && (input.action === "remove" || previous.url !== entries[index]?.url || previous.apiKey !== entries[index]?.apiKey))
        this.catalog.remove(previous.id);
    } finally { fs.rmSync(temporary,{force:true}); }
  }
}
