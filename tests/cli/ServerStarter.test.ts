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
    expect(dependencies.waitUntilRunning).toHaveBeenCalledWith(expect.any(String), 90_000);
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
      "server did not become ready within 90 seconds",
    );
  });

  test("starts a fresh local Profile without login or Feishu during initialization", async () => {
    const local = { ...config, feishu: { ...config.feishu, appId: undefined, appSecret: undefined } };
    const deps = createDependencies({ readyAfterWait: true });
    await expect(startInitializedServer({ skipFeishu: true }, {
      loadConfig: () => local, startServer: current => startServer(current, deps),
      restartServer: vi.fn(), readHealth: vi.fn(),
    })).resolves.toEqual({ status: "started" });
    expect(deps.spawnSupervisor).toHaveBeenCalledWith(local);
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
        readHealth: async () => ({ pid: 1, ready: true, feishuAppId: "cli_app", feishu: { state: "connected" } }),
      },
    )).resolves.toEqual({ status: "started" });
    expect(loadInitializedConfig).toHaveBeenCalledWith("D:/profile/config.yaml");
    expect(startInitializedConfig).toHaveBeenCalledWith(config);
    expect(restartInitializedConfig).not.toHaveBeenCalled();
  });

  test("explicit setup waits for the new worker and the requested bot, not the previous connection", async () => {
    const online = { pid: 1, ready: true, feishuAppId: "cli_app", feishu: { state: "connected" } };
    const readHealth = vi.fn().mockResolvedValueOnce(online).mockResolvedValueOnce(online)
      .mockResolvedValueOnce({ ...online, pid: 2, feishuAppId: "other" })
      .mockResolvedValueOnce({ ...online, pid: 2, feishu: { state: "failed" } });
    const restartServer = vi.fn();
    await expect(startInitializedServer({ skipFeishu: false }, {
      loadConfig: () => config, startServer: async () => ({ status: "already-running" }),
      restartServer, readHealth,
    })).rejects.toThrow(/飞书|Lark/);
    expect(restartServer).toHaveBeenCalledTimes(1);
    expect(readHealth).toHaveBeenCalledTimes(4);
  });

  test("schedules a safe restart when the initialized server is already running", async () => {
    const loadInitializedConfig = vi.fn(() => config);
    const startInitializedConfig = vi.fn(async () => ({ status: "already-running" as const }));
    const restartInitializedConfig = vi.fn(async () => undefined);

    await expect(startInitializedServer(
      { skipFeishu: true, configPath: "D:/profile/config.yaml" },
      {
        loadConfig: loadInitializedConfig,
        startServer: startInitializedConfig,
        restartServer: restartInitializedConfig,
        readHealth: vi.fn(),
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
        readHealth: vi.fn(),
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
