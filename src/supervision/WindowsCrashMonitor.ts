import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

type Log = (event: string, fields: Record<string, unknown>) => void;
const keepDumps = 3;

function toolPath(value: string, expected: RegExp): string {
  if (!/^[A-Z]:[\\/]/i.test(value) || !expected.test(path.win32.basename(value))) {
    throw new Error("Expected an absolute local path to the Windows diagnostic tool.");
  }
  return value;
}

// ProcDump writes the dump while the faulting process is suspended, before its exit event.
export function monitorWindowsWorker(
  pid: number,
  directory: string,
  log: Log,
  env = process.env,
  platform = process.platform,
): (() => string | undefined) | undefined {
  const configured = env.AGENT_BOT_WINDOWS_PROCDUMP?.trim();
  if (platform !== "win32" || !configured) return;
  const dump = path.resolve(directory, "worker-" + Date.now() + "-" + pid + ".dmp");
  try {
    const program = toolPath(configured, /^procdump(?:64a?)?\.exe$/i);
    const monitor = spawn(program, ["-mt", "-e", "-n", "1", "-at", "10", String(pid), dump], {
      cwd: directory, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
    });
    let attached = false;
    let exited = false;
    let failed = false;
    let banner = "";
    monitor.stdout.on("data", (chunk: Buffer) => {
      if (attached) return;
      // Sysinternals builds emit either ASCII or UTF-16LE. Never persist raw debugger output.
      banner = (banner + chunk.toString("latin1").replaceAll("\0", "")).slice(-4096);
      if (banner.includes("Press Ctrl-C to end monitoring")) {
        attached = true;
        log("native_monitor_ready", { pid, monitorPid: monitor.pid });
      }
    });
    monitor.once("error", error => {
      failed = true;
      log("native_monitor_failed", { pid, error: error.message });
    });
    monitor.once("close", code => {
      // ProcDump can return the number of dumps written as a nonzero exit code.
      if (!failed && !exited && !fs.existsSync(dump)) log("native_monitor_stopped", { pid, attached, code });
    });
    return () => {
      exited = true;
      try {
        if (!fs.existsSync(dump)) return;
        const header = Buffer.alloc(4);
        const fd = fs.openSync(dump, "r");
        try { fs.readSync(fd, header); } finally { fs.closeSync(fd); }
        if (header.toString("ascii") !== "MDMP") throw new Error("Invalid minidump header.");
      } catch (error) {
        log("native_dump_failed", { pid, error: String(error) });
        return;
      }
      try {
        pruneDumps(directory);
        const debuggerPath = env.AGENT_BOT_WINDOWS_CDB?.trim();
        if (debuggerPath) writeStack(toolPath(debuggerPath, /^cdb\.exe$/i), dump, pid, log);
      } catch (error) {
        log("native_dump_processing_failed", { pid, error: String(error) });
      }
      return dump;
    };
  } catch (error) {
    log("native_monitor_failed", { pid, error: String(error) });
    return;
  }
}

function pruneDumps(directory: string): void {
  const dumps = fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^worker-\d{13}-\d+\.dmp$/.test(entry.name))
    .map(entry => entry.name).sort().reverse();
  for (const name of dumps.slice(keepDumps)) {
    const file = path.join(directory, name);
    fs.rmSync(file + ".txt", { force: true });
    fs.rmSync(file, { force: true });
  }
}

function writeStack(cdb: string, dump: string, pid: number, log: Log): void {
  const node = path.dirname(process.execPath);
  const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  // Use local images only. The dump is still usable if symbols or the debugger are missing.
  execFile(cdb, [
    "-sins", "-noshell", "-nosqm", "-y", node, "-i", node + ";" + system,
    "-z", dump, "-c", ".exr -1;.ecxr;kn 30;q",
  ], { windowsHide: true, timeout: 60_000, cwd: path.dirname(cdb) }, (error, output) => {
    const stackPath = dump + ".txt";
    try {
      if (error) throw error;
      if (!output.includes("ExceptionCode:") || !output.includes("Call Site")) {
        throw new Error("Debugger did not return an exception stack.");
      }
      if (!fs.existsSync(dump)) return;
      fs.writeFileSync(stackPath, output, { flag: "wx", mode: 0o600 });
      log("native_stack_saved", { pid, stackPath });
    } catch (failure) {
      log("native_stack_failed", { pid, error: failure instanceof Error && "code" in failure ? String(failure.code) : String(failure) });
    }
  });
}
