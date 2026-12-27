import { z } from "zod";
import type { ResponsesApiStore } from "../config/ResponsesApiStore.js";

const answer = z.object({
  status:z.string().optional(),
  output_text:z.string().optional(),
  output:z.array(z.object({
    type:z.string(), role:z.string().optional(),
    content:z.array(z.object({type:z.string(), text:z.string().optional()})).nullish(),
  })).optional(),
});
const usageData = z.object({usage:z.object({
  input_tokens:z.number(), output_tokens:z.number(),
  input_tokens_details:z.object({cached_tokens:z.number()}),
})});

export interface AgentBotInput {
  instructions: string;
  text: string;
  images?: readonly string[];
}

class ResponsesHttpError extends Error {
  constructor(readonly status:number) { super("Responses API HTTP "+status); }
  get modelRejected() { return [400,403,404,410,422].includes(this.status); }
}

// One-shot Workspace inference only. No task runtime, filesystem access or tool dispatcher.
export class AgentBotAgent {
  private readonly testing = new Set<string>();
  constructor(readonly providers: ResponsesApiStore) {}

  async test(provider:string,model:string,signal:AbortSignal) {
    const selected = this.select(provider,model);
    if (!selected) return;
    if (this.testing.has(provider)) return {ok:false,message:"该接口正在测试，请稍后再试。"};
    const started = Date.now();
    const timeout = AbortSignal.timeout(20_000);
    this.testing.add(provider);
    try {
      await selected.generate({instructions:"Reply only with OK.",text:"Hello"},AbortSignal.any([signal,timeout]));
      if (!this.providers.recordCheck(provider,selected.revision,model,true)) return;
      return {ok:true,elapsedMs:Date.now()-started};
    } catch (error) {
      if (signal.aborted || this.providers.get(provider)?.revision !== selected.revision) return;
      let message = "未收到有效回复，请检查接口地址或稍后重试。";
      if (timeout.aborted) message = "测试超时，请稍后重试。";
      if (error instanceof ResponsesHttpError) {
        if (error.status === 401) message = "认证失败，请检查 API Key。";
        else if (error.status === 429) message = "请求受限，请检查额度或稍后重试。";
        else if (error.modelRejected) message = "模型不可用，请检查模型 ID 和访问权限。";
        else message = "接口暂时不可用，请稍后重试。";
        message += " ("+error.status+")";
      }
      return {ok:false,message};
    } finally { this.testing.delete(provider); }
  }

  select(provider?: string, model?: string, effort?: string) {
    if (!provider || !model) return;
    const api = this.providers.get(provider);
    if (!api?.models.includes(model)) return;
    const {revision} = api;
    return {
      revision,
      generate: async (input: AgentBotInput, signal: AbortSignal) => {
        signal.throwIfAborted();
        const current = this.providers.get(provider);
        if (!current || current.revision !== revision) throw new Error("Responses API changed");
        const response = await fetch(current.url,{
          method:"POST", redirect:"error", signal,
          headers:{"Content-Type":"application/json",...(current.apiKey ? {Authorization:"Bearer "+current.apiKey} : {})},
          body:JSON.stringify({
            model, instructions:input.instructions, store:false, stream:false, tools:[], tool_choice:"none",
            reasoning:effort ? {effort} : undefined,
            input:[{role:"user",content:[{type:"input_text",text:input.text},
              ...(input.images ?? []).map(image_url => ({type:"input_image",image_url}))]}],
          }),
        });
        if (!response.ok) {
          await response.body?.cancel();
          const error = new ResponsesHttpError(response.status);
          if (error.modelRejected) this.providers.recordCheck(provider,revision,model,false);
          throw error;
        }
        const raw: unknown = await response.json();
        const result = answer.parse(raw);
        if (result.status && result.status !== "completed") throw new Error("Incomplete Responses API result");
        if (result.output?.some(item => !["message","reasoning"].includes(item.type)))
          throw new Error("Unexpected tool in Responses API result");
        const text = result.output_text ?? result.output?.filter(item => item.type === "message" &&
          (!item.role || item.role === "assistant")).flatMap(item => item.content ?? [])
          .filter(part => part.type === "output_text").map(part => part.text).join("");
        if (!text?.trim()) throw new Error("Missing Responses API text");
        const counts = usageData.safeParse(raw).data?.usage;
        return {text,usage:counts && {
          inputTokens:counts.input_tokens,outputTokens:counts.output_tokens,
          cachedInputTokens:counts.input_tokens_details.cached_tokens,
        }};
      },
    };
  }
}

export type AgentBotModel = NonNullable<ReturnType<AgentBotAgent["select"]>>;
