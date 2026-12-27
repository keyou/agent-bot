import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

export const modelLabel = z.string().trim().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/);
const efforts = z.array(modelLabel.max(32)).max(32);
const discovered = z.object({id:modelLabel, efforts:efforts.optional(), unavailable:z.boolean().optional()});
const snapshot = z.object({
  key:z.string(), at:z.number(), models:z.array(discovered).max(2048),
});
const page = z.object({data:z.array(z.unknown()),has_more:z.boolean().optional(),last_id:modelLabel.nullish()});
const remote = z.object({
  id:modelLabel,
  reasoning:z.object({supported_efforts:efforts}).optional().catch(undefined),
  available:z.boolean().optional().catch(undefined),
  disabled:z.boolean().optional().catch(undefined),
  usage_limited:z.boolean().optional().catch(undefined),
  status:z.string().optional().catch(undefined),
});
type Endpoint = {id:string; url:string; apiKey?:string};
type Snapshot = z.infer<typeof snapshot>;

function endpointKey(api:Endpoint) {
  return createHash("sha256").update(JSON.stringify([api.id,api.url,api.apiKey])).digest("hex");
}

async function discover(api:Endpoint) {
  const url = new URL("models",api.url);
  const signal = AbortSignal.timeout(8000);
  const models = new Map<string,z.infer<typeof discovered>>();
  let remaining = 2 * 1024 * 1024;
  for (let i = 0; i < 10; i++) {
    const response = await fetch(url.href,{
      redirect:"error",signal,headers:{Accept:"application/json",...(api.apiKey ? {Authorization:"Bearer "+api.apiKey} : {})},
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return;
    }
    const chunks:Uint8Array[] = [];
    for await (const chunk of response.body) {
      remaining -= chunk.byteLength;
      if (remaining < 0) return;
      chunks.push(chunk);
    }
    const result = page.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    for (const row of result.data) {
      const item = remote.safeParse(row).data;
      if (!item) continue;
      const levels = item.reasoning?.supported_efforts;
      const unavailable = item.available === false || item.disabled || item.usage_limited ||
        ["disabled","unavailable","retired"].includes(item.status ?? "");
      models.set(item.id,{id:item.id,efforts:levels ? [...new Set(levels)] : models.get(item.id)?.efforts,
        unavailable:unavailable || undefined});
      if (models.size > 2048) return;
    }
    if (!result.has_more) return models.size ? [...models.values()] : undefined;
    if (!result.last_id || result.last_id === url.searchParams.get("after")) return;
    url.searchParams.set("after",result.last_id);
  }
}

// Discovery is a cache, never part of the user's editable YAML or a model's inference revision.
export class ResponsesModelCatalog {
  private readonly cache = new Map<string,Snapshot>();
  private readonly pending = new Map<string,Promise<boolean>>();
  constructor(private readonly directory:string) {}

  private file(id:string) { return path.join(this.directory,id+".json"); }

  read(api:Endpoint) {
    const key = endpointKey(api);
    let entry = this.cache.get(api.id);
    if (entry?.key !== key) {
      try { entry = snapshot.parse(JSON.parse(fs.readFileSync(this.file(api.id),"utf8"))); }
      catch { entry = undefined; }
      if (entry?.key !== key) entry = {key,at:0,models:[]};
      this.cache.set(api.id,entry);
    }
    return {models:entry.models,stale:!entry.at || Date.now()-entry.at >= 600_000};
  }

  remove(id:string) {
    this.cache.delete(id);
    try { fs.rmSync(this.file(id),{force:true}); } catch { /* Cache cleanup is best effort. */ }
  }

  refresh(api:Endpoint, current:()=>Endpoint | undefined) {
    const key = endpointKey(api);
    const pending = this.pending.get(key);
    if (pending) return pending;
    const request = discover(api).then(models => {
      const active = current();
      if (!models || !active || endpointKey(active) !== key) return false;
      const entry = {key,at:Date.now(),models};
      this.cache.set(api.id,entry);
      const file = this.file(api.id), temp = file+"."+randomUUID()+".tmp";
      try {
        fs.mkdirSync(this.directory,{recursive:true,mode:0o700});
        fs.writeFileSync(temp,JSON.stringify(entry),{flag:"wx",mode:0o600});
        fs.renameSync(temp,file);
      } catch { /* A read-only profile can still use in-memory discovery. */ }
      finally { fs.rmSync(temp,{force:true}); }
      return true;
    }).catch(() => false).finally(() => this.pending.delete(key));
    this.pending.set(key,request);
    return request;
  }
}
