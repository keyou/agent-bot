import { cityStatus, nextProject } from "./City.js";
import { WeatherFeed, location, openMeteo, type WeatherSource } from "./Climate.js";
import { timeZone } from "./LocalTime.js";
import { syncWeather } from "./Weather.js";
import { StageManager, inventory, preference, scene, pageId, ticket } from "./Scene.js";
import { complete, daydream, displayGift } from "./Wish.js";
import { advanceStep, exploreNearby, skill } from "./Expedition.js";
import { enterCity, discover, leave, meet, returnTrip, type PetContext } from "./World.js";
import { z } from "zod";
import { settleYard } from "./Backyard.js";
import { accompany, advance, alignActivity, collect, day, describe, interact, type Fact } from "./Life.js";
import { PetStore, settingsPatch } from "./Store.js";
import { arrange, arrangeItem, collection, exhibits, naturalize, nature, preserve } from "./Decor.js";
import { paid, projectReady, readyFor } from "./Pasture.js";
import { Atelier, type Artist } from "./Atelier.js";

const pace = z.number().int().min(0).max(3).default(1);
const command = z.discriminatedUnion("op", [
  arrange,
  nature,
  collection,
  z.object({
    op: z.literal("cities"),
    name: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[\p{L}\p{M} .’'-]+$/u),
  }),
  z.object({ op: z.literal("climate"), location: location.nullable() }),
  z.object({
    op: z.literal("step"),
    index: z.number().int().min(0).max(7),
    actual: skill,
    until: z.number().int(),
  }),
  z.object({ op: z.literal("explore"), destination: z.enum(["summit", "project"]).optional() }),
  z.object({ op: z.literal("keep"), at: z.number().int().nonnegative() }),
  z.object({
    op: z.literal("tick"),
    zone: timeZone.optional().catch(undefined),
    active: z.boolean(),
    enter: z.boolean().optional(),
    focus: z.boolean().optional(),
    claim: z.boolean().optional(),
    scene: scene.optional(),
    pace,
  }),
  z.object({ op: z.literal("release"), page: pageId }),
  z.object({
    op: z.literal("played"),
    id: ticket,
    index: z.number().int().min(0).max(11),
    ok: z.boolean(),
    pace,
  }),
  z.object({ op: z.literal("play"), scene, verb: preference.optional() }),
  z.object({ op: z.literal("open") }),
  z.object({
    op: z.literal("trip"),
    action: z.enum(["visit", "back", "move", "defer"]),
    id: z.string().min(1).max(200).optional(),
  }),
  z.object({ op: z.literal("collect"), action: z.enum(["digits", "icons"]), until: z.number().int() }),
  z.object({ op: z.literal("care"), action: z.enum(["feed", "walk", "pat", "rest", "water"]) }),
  z.object({ op: z.literal("save"), prefs: settingsPatch }),
]);
export class PetError extends Error {}
export class Companion {
  private readonly store: PetStore;
  private closed = false;
  private stage = new StageManager();
  private readonly feed: WeatherFeed;
  private readonly atelier: Atelier;
  constructor(
    directory: string,
    private clock = Date.now,
    weatherSource: WeatherSource = openMeteo,
    artist?: Artist,
  ) {
    this.store = new PetStore(directory, clock());
    this.feed = new WeatherFeed(weatherSource, clock);
    this.atelier = new Atelier(this.store,clock,artist);
  }
  private setZone() {
    const { life, browserZone } = this.store.profile;
    const zone = life.climate?.zone ?? browserZone;
    if (life.zone === zone) return;
    life.zone = zone;
    life.daily.date = day(life.at, zone);
  }
  private refreshWeather() {
    const { life } = this.store.profile;
    const climate = life.climate;
    if (!climate) return;
    return this.feed.refresh(climate, (reading) => {
      if (this.closed || climate !== life.climate) return;
      // Settle elapsed time under the old conditions, never today's weather for yesterday.
      this.advance();
      const at = this.clock();
      syncWeather(life, at, reading);
      this.setZone();
      alignActivity(life, at);
      const events: Fact[] = [];
      settleYard(life, at, events);
      this.store.save();
    });
  }
  chatStarted() {
    const { life, prefs } = this.store.profile;
    if (this.closed || !prefs.awareness) return;
    this.advance();
    life.daily.chats++;
    this.store.save();
  }
  private advance() {
    const now = this.clock();
    preserve(this.store.profile.life);
    advance(this.store.profile.life, now);
    this.store.save();
  }
  private pieces(city: string, scope: "active" | "local" | "all") {
    return exhibits(this.store.profile.life, city, this.clock(), scope).map(item =>
      item.design ? { ...item, art: this.store.artwork(item.id) } : item);
  }
  private snapshot(city?: string, scope: "active" | "local" = "active") {
    const { life, prefs } = this.store.profile;
    const place = life.world.places.find((p) => p.id === city);
    const figure = life.winter?.figure;
    if (preserve(life)) this.store.save();
    const shelf = {
      id: city,
      exhibits: this.pieces(city ?? "", scope),
      revision: life.world.cabinet!.revision,
    };
    return {
      shelf: city ? undefined : shelf,
      atelier: this.atelier.status(this.clock()),
      life: describe(life, this.clock()),
      climate: life.climate ? { name: life.climate.location.name, failed: !!life.climate.failed } : null,
      workshop: inventory(life, city),
      local: city
        ? {
            ...shelf,
            map: place?.map,
            works: place?.works ?? [],
            next: cityStatus(place)?.next,
            ...(figure?.city === city ? { snowman: Math.ceil(figure.size) } : {}),
            tree: place?.tree?.days ?? 0,
            mark: place?.marks[0]?.text,
          }
        : undefined,
      prefs,
    };
  }
  close() {
    this.closed = true;
    this.atelier.cancel();
    this.feed.cancel();
    this.store.close();
  }
  async request(raw: unknown, context: PetContext = {}): Promise<unknown> {
    const result = command.safeParse(raw);
    if (!result.success || this.closed) throw new PetError("宠物暂时无法处理这个请求。");
    const cmd = result.data;
    const source = z.object({ page: pageId.optional() }).safeParse(raw);
    if (!source.success) throw new PetError("页面标识有误。");
    const page = source.data.page;
    if (cmd.op === "release") {
      this.stage.release(cmd.page);
      return {};
    }
    const now = this.clock();
    const { life, prefs } = this.store.profile;
    if (this.atelier.busy && ["play", "explore", "step", "collect", "nature", "trip"].includes(cmd.op))
      throw new PetError("正在创作，等我做完再来吧。");
    if (cmd.op === "cities") {
      try {
        return { cities: await this.feed.search(cmd.name) };
      } catch {
        throw new PetError("暂时查不到城市，请稍后重试。");
      }
    }
    const master =
      page && cmd.op === "tick"
        ? this.stage.renew(page, context.city, now, cmd.focus ?? false, cmd.claim ?? false)
        : this.stage.owns(page, context.city, now);
    if (
      !master &&
      (page || this.stage.occupied(now)) &&
      ["played", "tick", "step", "collect", "play", "explore", "nature"].includes(cmd.op)
    )
      return {
        ...this.snapshot(context.city),
        presence: { resident: false, retry: this.stage.waiting ? 900 : 5500 },
      };
    if (cmd.op === "tick" && cmd.zone) {
      this.store.profile.browserZone = cmd.zone;
      this.setZone();
    }
    this.advance();
    if (cmd.op === "climate") {
      this.feed.cancel();
      life.climate = cmd.location ? { location: cmd.location, next: now } : undefined;
      this.setZone();
      life.sky = "cloud";
      life.forecastAt = now + 30 * 60_000;
      if (life.winter) delete life.winter.rainbowUntil;
      alignActivity(life, now);
      this.store.save();
      if (cmd.location) await this.refreshWeather();
      if (this.closed) throw new PetError("kaka 已离线。");
      return this.snapshot(context.city);
    }
    if (context.city || context.towns) {
      discover(life, context, now, prefs.awareness);
      if (context.city && cmd.op === "tick" && (cmd.enter ?? cmd.active)) enterCity(life, context.city, now);
      alignActivity(life, now);
      this.store.save();
    }
    switch (cmd.op) {
      case "collection":
        return { items: this.pieces(context.city ?? "", "all"), version: life.world.cabinet!.revision };
      case "nature":
        if (cmd.kind !== "deer" && !readyFor(life, "sow", now)) return this.snapshot(context.city);
        const beforeNature = life.world.cabinet!.revision;
        naturalize(life, context.city ?? "", cmd, now);
        if (cmd.kind !== "deer" && beforeNature !== life.world.cabinet!.revision) paid(life, "sow", now);
        this.store.save();
        return this.snapshot(context.city);
      case "arrange": {
        if (!arrangeItem(life, context.city ?? "", cmd, now))
          throw new PetError("作品发生了变化，请重新选择。");
        this.store.save();
        return this.snapshot(context.city, "local");
      }
      case "play": {
        if (!master || !this.stage.available(life, context.city))
          throw new PetError("等我忙完、吃饱，天气合适就来。");
        if (!this.stage.planLocal(life, cmd.scene, now, cmd.verb))
          throw new PetError("附近没有合适的道具，换个地方再试试。");
        return { ...this.snapshot(context.city), cue: this.stage.current(life, context.city, now) };
      }
      case "played": {
        const before = life.world.shop?.count ?? 0;
        if (master) {
          this.stage.finish(life, context.city, now, cmd.id, cmd.index, cmd.ok, cmd.pace);
          this.store.save();
        }
        return {
          ...this.snapshot(context.city),
          applied: (life.world.shop?.count ?? 0) > before,
          cue: this.stage.current(life, context.city, now),
        };
      }
      case "keep": {
        const event = displayGift(life, cmd.at, now);
        if (event) this.store.save();
        return { ...this.snapshot(context.city), note: event?.text };
      }
      case "step": {
        advanceStep(life, now, context.city, cmd);
        this.store.save();
        return this.snapshot(context.city);
      }
      case "explore": {
        if (life.world.here && life.world.here !== context.city)
          throw new PetError("我在别的城市，等回来一起出发吧。");
        const project = nextProject(life.world.places.find((p) => p.id === context.city));
        if (cmd.destination === "project" && !project) throw new PetError("这里的小工程都完工啦。");
        if (cmd.destination === "project" && project && !projectReady(life,project,now))
          throw new PetError("等我备齐种子和材料，攒足体力再开工吧。");
        const path =
          cmd.destination === "project" && project
            ? (["pack", "scout", project, "sketch", "return"] as const)
            : cmd.destination === "summit"
              ? (["pack", "summit", "inspect", "sketch", "return"] as const)
              : undefined;
        if (!exploreNearby(life, now, path && [...path]))
          throw new PetError("先把手头的事忙完，等天气和体力都合适再去吧。");
        this.store.save();
        return this.snapshot(context.city);
      }
      case "trip": {
        const w = life.world,
          events = [];
        let text: string;
        if (cmd.action === "defer" && w.proposal && cmd.id === w.proposal) {
          delete w.proposal;
          w.considerAfter = now + 7 * 86400000;
          text = "先不搬家啦。这里也有我舍不得的风景。";
        } else if (cmd.action === "back" && returnTrip(life, now)) text = "收好背包，往家走啦。";
        else if (
          (cmd.action === "visit" || cmd.action === "move") &&
          cmd.id &&
          leave(life, cmd.id, now, cmd.action === "move")
        )
          text =
            cmd.action === "move"
              ? "你同意了！我先把家里的宝贝收好，再去新家。"
              : "去别的城市住几小时，看看那里的风景。";
        else throw new PetError("暂时不能出发，等雨停、休息好或当前行程结束后再试。");
        events.push({ kind: "journey-" + now, at: now, text });
        settleYard(life, now, events);
        this.store.save();
        return { ...this.snapshot(context.city), note: text };
      }
      case "tick": {
        if (life.climate && now >= life.climate.next)
          void this.refreshWeather()?.catch(() => {
            /* Retry on the next visit. */
          });
        const first = daydream(life, now);
        const together =
          cmd.active &&
          context.city &&
          context.city === life.world.here &&
          prefs.awareness &&
          complete(life, "listen", now);
        if (first || together) this.store.save();
        const greeting = cmd.active && prefs.awareness && accompany(life, now);
        const reunion = cmd.active && prefs.awareness && meet(life, now, day(now, life.zone), context.city);
        this.store.save();
        const need = master && page && cmd.focus && cmd.pace && cmd.scene && context.city && this.stage.free(now)
          ? this.atelier.begin(context.city, cmd.scene, now) : undefined;
        return {
          ...this.snapshot(context.city),
          ...(page
            ? {
                presence: { resident: true, retry: this.atelier.busy ? 2000 : 5500, ttl: 12000 },
                cue: this.atelier.busy ? undefined : this.stage.current(life, context.city, now, cmd.scene, !!cmd.pace, need),
              }
            : {}),
          greeting: greeting ? greeting.text : reunion ? reunion.text : undefined,
        };
      }
      case "collect": {
        const facts = context.city === life.world.here ? collect(life, cmd.action, cmd.until, now) : [];
        if (facts.length) this.store.save();
        return { ...this.snapshot(context.city), applied: facts.length > 0 };
      }
      case "care": {
        const fact = interact(life, cmd.action, now);
        if (!fact)
          throw new PetError(
            cmd.action === "walk" && life.sky === "rain"
              ? "外面在下雨，等雨停了再去吧。"
              : "我想先歇一下，过一会儿再试吧。",
          );
        const events = [fact];
        settleYard(life, now, events);
        this.store.save();
        break;
      }
      case "save": {
        if (cmd.prefs.awareness === false) {
          delete life.world.favorite;
          delete life.world.proposal;
          life.world.lastSeen = 0;
          life.world.days = 0;
          life.world.reunions = 0;
          delete life.world.lastDay;
          life.week = [];
          Object.assign(life.daily, { minutes: 0, chats: 0, late: false, lastMinute: -1 });
        }
        this.store.updateSettings(cmd.prefs);
        if (cmd.prefs.creations === false) this.atelier.cancel();
        break;
      }
    }
    return this.snapshot(context.city, cmd.op === "open" ? "local" : "active");
  }
}
