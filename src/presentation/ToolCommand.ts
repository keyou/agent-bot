export function formatShellCommandForDisplay(command: string): string {
  const normalized = command.replace(/\r\n/g, "\n");
  let result = "";
  let quote: "'" | "\"" | undefined;

  for (let index = 0; index < normalized.length; index += 1) {
    const character = normalized[index] ?? "";

    if (quote) {
      result += character;
      if ((character === "\\" || character === "`") && quote === "\"") {
        if (index + 1 < normalized.length) result += normalized[++index];
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }

    if (character === "'" || character === "\"") {
      quote = character;
      result += character;
      continue;
    }

    if (character === "\\" || character === "`" || character === "^") {
      result += character;
      if (index + 1 < normalized.length) result += normalized[++index];
      continue;
    }

    const operator = readShellDisplayOperator(normalized, index);
    if (!operator) {
      result += character;
      continue;
    }

    result += operator;
    index += operator.length - 1;
    while (index + 1 < normalized.length && /\s/.test(normalized[index + 1] ?? "")) index += 1;
    if (index + 1 < normalized.length) result += " \\\n  ";
  }

  return result;
}

function readShellDisplayOperator(command: string, index: number): string | undefined {
  for (const operator of ["&&", "||", "|&", ";", "|"]) {
    if (command.startsWith(operator, index)) return operator;
  }
  return undefined;
}


export function displayToolCommand(command: string): string | undefined {
  const clean = stripAnsi(command).trim();
  return unwrapShellCommand(clean);
}

export function unwrapShellCommand(command: string): string | undefined {
  return unwrapPowerShellCommand(command) ?? unwrapPosixShellCommand(command);
}

function unwrapPowerShellCommand(command: string): string | undefined {
  const executable = command.match(
    /^(?:"[^"]*(?:pwsh|powershell)\.exe"|(?:\S*[\\/])?(?:pwsh|powershell)(?:\.exe)?)(?=\s|$)/i,
  );
  if (!executable) return undefined;
  const args = command.slice(executable[0].length);
  const commandFlag = /(?:^|\s)-(?:Command|c)(?:\s+|$)/i.exec(args);
  if (!commandFlag) return undefined;
  const payload = args.slice(commandFlag.index + commandFlag[0].length).trim();
  if (!payload) return undefined;
  return unwrapShellPayload(payload);
}

function unwrapPosixShellCommand(command: string): string | undefined {
  let executable = readCommandWord(command, 0);
  if (!executable) return undefined;

  if (posixExecutableName(executable.value) === "env") {
    let cursor = executable.end;
    while (true) {
      const candidate = readCommandWord(command, cursor);
      if (!candidate) return undefined;
      const name = posixExecutableName(candidate.value);
      if (isPosixShell(name)) {
        executable = candidate;
        break;
      }
      if (!candidate.value.startsWith("-") && !/^[A-Za-z_][A-Za-z0-9_]*=/.test(candidate.value)) {
        return undefined;
      }
      cursor = candidate.end;
    }
  } else if (!isPosixShell(posixExecutableName(executable.value))) {
    return undefined;
  }

  const args = command.slice(executable.end);
  const commandFlag = /(?:^|\s)(?:-[A-Za-z]*c[A-Za-z]*|--command)(?:\s+|=)/.exec(args);
  if (!commandFlag) return undefined;
  const payload = args.slice(commandFlag.index + commandFlag[0].length).trim();
  if (!payload) return undefined;
  return unwrapShellPayload(payload);
}

function readCommandWord(command: string, start: number): { value: string; end: number } | undefined {
  let cursor = start;
  while (cursor < command.length && /\s/.test(command[cursor] ?? "")) cursor += 1;
  if (cursor >= command.length) return undefined;

  const quote = command[cursor];
  if (quote === "\"" || quote === "'") {
    const endQuote = command.indexOf(quote, cursor + 1);
    if (endQuote < 0) return undefined;
    return { value: command.slice(cursor + 1, endQuote), end: endQuote + 1 };
  }

  const word = /^\S+/.exec(command.slice(cursor));
  if (!word) return undefined;
  return { value: word[0], end: cursor + word[0].length };
}

function posixExecutableName(executable: string): string {
  return executable.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? "";
}

function isPosixShell(executable: string): boolean {
  return executable === "sh"
    || executable === "bash"
    || executable === "zsh"
    || executable === "dash"
    || executable === "ksh"
    || executable === "fish";
}

function unwrapShellPayload(payload: string): string | undefined {
  if (payload[0] !== "\"" && payload[0] !== "'") return payload;
  const decoded = decodeQuotedShellWord(payload)?.trim();
  return decoded || undefined;
}

function decodeQuotedShellWord(value: string): string | undefined {
  let result = "";
  let quote: "'" | "\"" | undefined;
  let sawQuote = false;

  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";

    if (quote === "'") {
      if (character === "'") quote = undefined;
      else result += character;
      continue;
    }

    if (quote === "\"") {
      if (character === "\"") {
        quote = undefined;
        continue;
      }
      if (character === "\\") {
        const next = value[index + 1];
        if (next === "\n") {
          index += 1;
          continue;
        }
        if (next === "$" || next === "`" || next === "\"" || next === "\\") {
          result += next;
          index += 1;
          continue;
        }
      }
      result += character;
      continue;
    }

    if (character === "'" || character === "\"") {
      quote = character;
      sawQuote = true;
      continue;
    }
    if (/\s/.test(character)) return undefined;
    if (character === "\\") {
      const next = value[index + 1];
      if (next === undefined) return undefined;
      result += next;
      index += 1;
      continue;
    }
    result += character;
  }

  return sawQuote && quote === undefined ? result : undefined;
}


export function stripAnsi(value: string): string {
  return value
    .replace(/\u001B\][\s\S]*?(?:\u0007|\u001B\\|$)/g, "")
    .replace(/\u001B[P^_X][\s\S]*?(?:\u001B\\|$)/g, "")
    .replace(/\u001B\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001B[@-_]/g, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001A\u001C-\u001F\u007F-\u009F]/g, "");
}
