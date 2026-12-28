export function configuredAgentFamily(...candidates: (string | undefined)[]): "codex" | "traex" | undefined {
  for (const value of candidates) {
    const executable = value?.replaceAll("\\", "/").split("/").at(-1) ?? "";
    if (/^codex(?:\.(?:exe|cmd|bat|m?js))?$/iu.test(executable)) return "codex";
    if (/^(?:traex|traecli)(?:\.(?:exe|cmd|bat|m?js))?$/iu.test(executable)) return "traex";
  }
}
