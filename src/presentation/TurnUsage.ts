type TurnUsage = Partial<Record<"totalTokens" | "cachedInputTokens" | "totalTokensIncludingCache" | "modelCallCount" | "totalToolCount", number | null>>;
export type TurnUsageField = { text: string; title?: string };

export function turnUsageFields(usage: TurnUsage, language: "zh" | "en" = "zh") {
  const labels = language === "zh" ? {turnTokens:"本轮",nonCachedTokens:"非缓存",totalTokens:"总计",modelCalls:"模型调用",modelCallsDescription:"本轮有效 Token 用量更新次数",tools:"个工具"}
    : {turnTokens:"Turn",nonCachedTokens:"Non-cached",totalTokens:"Total",modelCalls:"Model calls",modelCallsDescription:"Effective token usage updates in this turn",tools:"tools"};
  const tokens: TurnUsageField[] = [], activity: TurnUsageField[] = [];
  if (usage.totalTokens != null) {
    const amount = `${formatTokenCount(usage.totalTokens)} tokens`;
    tokens.push(usage.cachedInputTokens == null ? { text: amount, title: labels.turnTokens } : {
      text: `${labels.nonCachedTokens} ${amount}`, title: `${labels.nonCachedTokens}: ${formatNumber(usage.totalTokens)} tokens`,
    });
  }
  if (usage.totalTokensIncludingCache != null) {
    tokens.push({
      text: `${labels.totalTokens} ${formatTokenCount(usage.totalTokensIncludingCache)} tokens`,
      title: `${labels.totalTokens}: ${formatNumber(usage.totalTokensIncludingCache)} tokens`,
    });
  }
  if (usage.modelCallCount != null && Number.isSafeInteger(usage.modelCallCount) && usage.modelCallCount >= 0) {
    activity.push({
      text: `${labels.modelCalls} ${formatNumber(usage.modelCallCount)}${language === "zh" ? " 次" : ""}`,
      title: labels.modelCallsDescription,
    });
  }
  if (usage.totalToolCount != null && usage.totalToolCount > 0) {
    activity.push({ text: `${formatNumber(usage.totalToolCount)} ${labels.tools}` });
  }
  return { tokens, activity };
}

export function formatNumber(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("en-US");
}

export function formatTokenCount(value: number): string {
  return Math.max(0, Math.floor(value)).toLocaleString("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  });
}
