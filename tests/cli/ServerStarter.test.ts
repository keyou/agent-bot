import { describe, expect, test, vi } from "vitest";
import type { AppConfig } from "../../src/config/schema.js";
import {
  startInitializedServer,
  startServer,
  type ServerStarterDependencies,
} from "../../src/cli/ServerStarter.js";

const config = {
  feishu: {
    appId: "cli_app",
    appSecret: "secret",
  },
  storage: {
    sqlitePath: "D:/tmp/agent-bot-test.sqlite",
  },
} as AppConfig;

describe("startServer", () => {
  test("returns without spawning when the server is already ready", async () => {
    const dependencies = createDependencies({ running: true });

    await expect(startServer(config, dependencies)).resolves.toEqual({
      status: "already-running",
    });
    expect(dependencies.isReachable).not.toHaveBeenCalled();
    expect(dependencies.spawnSupervisor).not.toHaveBeenCalled();
  });

  test("spawns the supervisor and waits for readiness", async () => {
    const dependencies = createDependencies({
      running: false,
      reachable: false,
      readyAfterWait: true,
    });

    await expect(startServer(config, dependencies)).resolves.toEqual({
      status: "started",
    });
    expect(dependencies.spawnSupervisor).toHaveBeenCalledWith(config);
    expect(dependencies.waitUntilRunning).toHaveBeenCalledWith(expect.any(String), 45_000);
  });

  test("waits for an existing startup without spawning another supervisor", async () => {
    const dependencies = createDependencies({
      running: false,
      reachable: true,
      readyAfterWait: true,
    });

    await expect(startServer(config, dependencies)).resolves.toEqual({
      status: "started",
    });
    expect(dependencies.spawnSupervisor).not.toHaveBeenCalled();
  });

  test("reports when a spawned supervisor never becomes ready", async () => {
    const dependencies = createDependencies({
      running: false,
      reachable: false,
      readyAfterWait: false,
    });

    await expect(startServer(config, dependencies)).rejects.toThrow(
      "server did not become ready within 45 seconds",
    );
  });

  test("starts without Feishu credentials", async () => {
    const dependencies = createDependencies({ readyAfterWait: true });

    await expect(startServer({
      ...config,
      feishu: {
        ...config.feishu,
        appId: undefined,
        appSecret: undefined,
      },
    }, dependencies)).resolves.toEqual({ status: "started" });
    expect(dependencies.readiness).toHaveBeenCalled();
  });

  test("preserves a failed Feishu connection when the local service becomes ready", async () => {
    const dependencies = createDependencies({});
    dependencies.waitUntilRunning = vi.fn(async () => ({ feishuFailed: true as const }));
    await expect(startServer(config, dependencies)).resolves.toEqual({ status: "started", feishuFailed: true });
  });
});

describe("startInitializedServer", () => {
  test("starts the server with the initialized configuration", async () => {
    const loadInitializedConfig = vi.fn(() => config);
    const startInitializedConfig = vi.fn(async () => ({ status: "started" as const }));
    const restartInitializedConfig = vi.fn(async () => undefined);

    await expect(startInitializedServer(
      { skipFeishu: false, configPath: "D:/profile/config.yaml" },
      {
        loadConfig: loadInitializedConfig,
        startServer: startInitializedConfig,
        restartServer: restartInitializedConfig,
      },
    )).resolves.toEqual({ status: "started" });
    expect(loadInitializedConfig).toHaveBeenCalledWith("D:/profile/config.yaml");
    expect(startInitializedConfig).toHaveBeenCalledWith(config);
    expect(restartInitializedConfig).not.toHaveBeenCalled();
  });

  test("schedules a safe restart when the initialized server is already running", async () => {
    const loadInitializedConfig = vi.fn(() => config);
    const startInitializedConfig = vi.fn(async () => ({ status: "already-running" as const }));
    const restartInitializedConfig = vi.fn(async () => undefined);

    await expect(startInitializedServer(
      { skipFeishu: false, configPath: "D:/profile/config.yaml" },
      {
        loadConfig: loadInitializedConfig,
        startServer: startInitializedConfig,
        restartServer: restartInitializedConfig,
      },
    )).resolves.toEqual({ status: "restart-scheduled" });
    expect(restartInitializedConfig).toHaveBeenCalledWith(config);
  });

  test("starts the local service when Feishu setup is skipped", async () => {
    const loadInitializedConfig = vi.fn(() => config);
    const startInitializedConfig = vi.fn(async () => ({ status: "started" as const }));
    const restartInitializedConfig = vi.fn(async () => undefined);

    await expect(startInitializedServer(
      { skipFeishu: true },
      {
        loadConfig: loadInitializedConfig,
        startServer: startInitializedConfig,
        restartServer: restartInitializedConfig,
      },
    )).resolves.toEqual({ status: "started" });
    expect(loadInitializedConfig).toHaveBeenCalled();
    expect(startInitializedConfig).toHaveBeenCalled();
    expect(restartInitializedConfig).not.toHaveBeenCalled();
  });
});

function createDependencies(options: {
  running?: boolean;
  reachable?: boolean;
  readyAfterWait?: boolean;
}): ServerStarterDependencies {
  return {
    readiness: vi.fn(async () => options.running ? {} : undefined),
    isReachable: vi.fn(async () => options.reachable ?? false),
    waitUntilRunning: vi.fn(async () => options.readyAfterWait ? {} : undefined),
    spawnSupervisor: vi.fn(),
  };
}
