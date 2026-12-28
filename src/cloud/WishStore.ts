import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import sharp from "sharp";
import { z } from "zod";
import { guestWishRequest, WISH_IMAGE_LIMIT, wishStages, type WishRequest } from "../protocol/WorkspaceWishes.js";
import { HttpError, RateLimiter } from "./HttpSecurity.js";

const moderation = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("update"), stage: z.enum(wishStages), version: z.string().trim().max(32),
    reply: z.string().trim().max(1800), replyId: z.uuid().optional() }),
  z.strictObject({ op: z.literal("removeReply"), id: z.uuid() }),
  z.strictObject({ op: z.literal("visibility"), hidden: z.boolean() }),
  z.strictObject({ op: z.literal("merge"), target: z.uuid() }),
  z.strictObject({ op: z.literal("delete") }),
]);
const listing = z.object({
  stage: z.enum(["all", "hidden", ...wishStages]).default("all"),
  sort: z.enum(["hot", "new", "recent"]).default("hot"),
  offset: z.coerce.number().int().min(0).max(10_000_000).default(0),
  search: z.string().trim().max(200).default(""),
});
type Page = Extract<WishRequest,{ op: "list" }> | z.infer<typeof listing>;
type Wish = { id: string; owner: string; stage: string; version: string; hidden: number };
const jpegUrl = (bytes: Buffer) => "data:image/jpeg;base64," + bytes.toString("base64");
const columns = `w.id, w.title, w.body, w.stage, w.created AS time, w.completed, w.changed, w.version,
  (SELECT COUNT(*) FROM wish_votes WHERE wish=w.id AND value=1) AS up,
  (SELECT COUNT(*) FROM wish_votes WHERE wish=w.id AND value=-1) AS down,
  (SELECT COUNT(*) FROM wish_images WHERE wish=w.id) AS imageCount,
  (SELECT COUNT(*) FROM wish_comments WHERE wish=w.id) AS commentCount,
  (SELECT COUNT(*) FROM wish_replies WHERE wish=w.id) AS replyCount`;
const personal = `w.owner IS @viewer AS mine, (w.owner IS @viewer AND w.unread) AS unread,
  COALESCE((SELECT value FROM wish_votes WHERE wish=w.id AND account=@viewer),0) AS vote`;

async function prepareImages(urls: string[]) {
  const result: { jpeg: Buffer; thumbnail: Buffer }[] = [];
  let total = 0;
  for (const url of urls) {
    try {
      const input = Buffer.from(url.slice(23), "base64");
      const image = sharp(input, { limitInputPixels: 3840 * 3840, failOn: "warning" });
      const info = await image.metadata();
      if (info.format !== "jpeg" || info.width > 3840 || info.height > 3840) throw new Error();
      // Decode and re-encode before making user supplied bytes public. Do not carry EXIF through.
      let jpeg = await image.rotate().jpeg({ quality: 90, mozjpeg: true }).toBuffer();
      if (jpeg.length > input.length) jpeg = await image.jpeg({ quality: 76 }).toBuffer();
      total += jpeg.length;
      if (total > WISH_IMAGE_LIMIT) throw new HttpError(413, "配图合计不能超过 5 MB。");
      const thumbnail = await sharp(jpeg).resize(160, 120, { fit: "inside", withoutEnlargement: true }).jpeg().toBuffer();
      result.push({ jpeg, thumbnail });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "请使用有效的图片。");
    }
  }
  return result;
}

export class WishStore {
  private readonly limits = new RateLimiter();
  constructor(private readonly db: Database.Database) {}

  private get(id: string, admin = false): Wish {
    const wish = this.db.prepare("SELECT id,owner,stage,version,hidden FROM wishes WHERE id=?").get(id) as Wish | undefined;
    if (!wish || (wish.hidden && !admin)) throw new HttpError(404, "愿望已不存在。");
    return wish;
  }

  private unread(account?: string): boolean {
    return !!account && !!this.db.prepare("SELECT 1 FROM wishes WHERE owner=? AND hidden=0 AND unread=1 LIMIT 1").get(account);
  }

  private replies(id: string) {
    return this.db.prepare("SELECT id,text,created AS time,edited FROM wish_replies WHERE wish=? ORDER BY created DESC,rowid DESC").all(id);
  }

  private comments(id: string, offset: number) {
    const total = this.db.prepare("SELECT COUNT(*) FROM wish_comments WHERE wish=?").pluck().get(id) as number;
    const rows = this.db.prepare(`SELECT id,body,created AS time FROM wish_comments WHERE wish=?
      ORDER BY created DESC,id DESC LIMIT 10 OFFSET ?`).all(id,offset) as {id:string}[];
    const thumbnails = this.db.prepare("SELECT thumbnail FROM wish_comment_images WHERE comment=? ORDER BY position").pluck();
    return {total, items:rows.map(row => ({...row, thumbnails:(thumbnails.all(row.id) as Buffer[]).map(jpegUrl)}))};
  }

  private list(input: Page, account?: string) {
    const admin = "stage" in input;
    const mine = !admin && input.tab === "mine";
    const done = !admin && input.tab === "done";
    const where = ["w.hidden = @hidden", "(instr(lower(w.title || ' ' || w.body),lower(@search))>0" +
      (admin ? " OR instr(lower(a.name || ' ' || w.owner || ' ' || w.id),lower(@search))>0)" : ")")];
    const params: Record<string,string|number|null> = { hidden: Number(admin && input.stage === "hidden"), search: input.search };
    if (admin) {
      if (input.stage !== "all" && input.stage !== "hidden") { where.push("w.stage=@stage"); params.stage=input.stage; }
    } else if (mine) { where.push("w.owner=@viewer"); params.viewer=account!; }
    else where.push(done ? "w.stage='done'" : "w.stage!='done'");
    const from = " FROM wishes w" + (admin ? " JOIN cloud_accounts a ON a.id=w.owner" : "") + " WHERE " + where.join(" AND ");
    const total = this.db.prepare("SELECT COUNT(*)"+from).pluck().get(params) as number;
    const limit = admin ? 50 : 20;
    const sort = done ? "completed DESC," : input.sort === "hot" ? "(up-down) DESC," : input.sort === "recent" ? "changed DESC," : "";
    const fields = admin ? `w.owner AS accountId, a.name, w.hidden,
      (SELECT public_id FROM cloud_public_ids WHERE kind='user' AND original_id=w.owner) AS userNumber` : personal;
    if (!admin) params.viewer=account ?? null;
    const rows = this.db.prepare(`SELECT ${columns},${fields},
      (SELECT text FROM wish_replies WHERE wish=w.id ORDER BY created DESC,rowid DESC LIMIT 1) AS latest
      ${from} ORDER BY ${mine?"w.unread DESC,":""}${sort} w.created DESC,w.id LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit, offset:input.offset }) as {id:string;imageCount:number}[];
    const thumbnails = this.db.prepare("SELECT thumbnail FROM wish_images WHERE wish=? ORDER BY position").pluck();
    const items = rows.map(row => admin ? { ...row, replies:this.replies(row.id) } : {
      ...row, thumbnails: row.imageCount ? (thumbnails.all(row.id) as Buffer[]).map(jpegUrl) : [],
    });
    const completed = this.db.prepare("SELECT COUNT(*) FROM wishes WHERE hidden=0 AND stage='done'").pluck().get();
    return { items, total, completed, limit, offset:input.offset, hasUnread:this.unread(account) };
  }

  adminList(params: URLSearchParams) { return this.list(listing.parse(Object.fromEntries(params))); }

  image(id: string, position: number, admin=false): Buffer {
    this.get(id,admin);
    const jpeg = this.db.prepare("SELECT jpeg FROM wish_images WHERE wish=? AND position=?").pluck().get(id,position) as Buffer | undefined;
    if (!jpeg) throw new HttpError(404, "图片已不存在。");
    return jpeg;
  }

  private editable(id: string, account: string) {
    const wish = this.get(id);
    if (wish.owner !== account || wish.stage !== "fresh") throw new HttpError(403, "只能修改自己尚未处理的愿望。");
  }

  async request(input: WishRequest, account?: string, authorized?: () => boolean): Promise<unknown> {
    if (!account && !guestWishRequest(input)) throw new HttpError(403, "请先登录。");
    if (input.op === "list") return this.list(input,account);
    if (input.op === "image") {
      if (!input.commentId) return { image: jpegUrl(this.image(input.id,input.position)) };
      this.get(input.id);
      const jpeg = this.db.prepare(`SELECT i.jpeg FROM wish_comment_images i JOIN wish_comments c ON c.id=i.comment
        WHERE c.wish=? AND c.id=? AND i.position=?`).pluck().get(input.id,input.commentId,input.position) as Buffer | undefined;
      if (!jpeg) throw new HttpError(404,"图片已不存在。");
      return {image:jpegUrl(jpeg)};
    }
    if (input.op === "comments") {
      this.get(input.id);
      return this.comments(input.id,input.offset);
    }
    if (input.op === "detail") {
      const w = this.get(input.id);
      if (account === w.owner) this.db.prepare("UPDATE wishes SET unread=0 WHERE id=? AND unread=1").run(w.id);
      const item = this.db.prepare(`SELECT ${columns},${personal} FROM wishes w WHERE id=@id`)
        .get({id:w.id,viewer:account??null}) as object;
      const images = (this.db.prepare("SELECT jpeg FROM wish_images WHERE wish=? ORDER BY position").pluck().all(w.id) as Buffer[]).map(jpegUrl);
      return { item:{...item, replies:this.replies(w.id), images},comments:this.comments(w.id,0),hasUnread:this.unread(account) };
    }
    if (!account) throw new HttpError(403, "请先登录。");
    if (input.op === "unread") return { hasUnread:this.unread(account) };
    if (input.op === "vote") {
      const w = this.get(input.id);
      if (w.owner===account || w.stage==="done") throw new HttpError(403, "不能给自己或已实现的愿望投票。");
      if (!input.value) this.db.prepare("DELETE FROM wish_votes WHERE wish=? AND account=?").run(w.id,account);
      else this.db.prepare(`INSERT INTO wish_votes (wish,account,value) VALUES (?,?,?)
        ON CONFLICT(wish,account) DO UPDATE SET value=excluded.value`).run(w.id,account,input.value);
      const counts = this.db.prepare("SELECT COUNT(*) FILTER(WHERE value=1) AS up,COUNT(*) FILTER(WHERE value=-1) AS down FROM wish_votes WHERE wish=?").get(w.id) as object;
      return {...counts,vote:input.value};
    }
    if (input.op === "complete") {
      const w = this.get(input.id);
      if (w.owner !== account) throw new HttpError(403, "只能将自己的愿望标记为已实现。");
      this.db.prepare(`UPDATE wishes SET stage='done',completed=@now,changed=@now
        WHERE id=@id AND owner=@account AND hidden=0 AND stage!='done'`).run({id:w.id,account,now:Date.now()});
      return {hasUnread:this.unread(account)};
    }
    if (input.op === "withdraw") {
      this.editable(input.id,account);
      this.db.prepare("DELETE FROM wishes WHERE id=?").run(input.id);
      return {hasUnread:this.unread(account)};
    }
    if (input.op==="edit") this.editable(input.id,account);
    if (input.op==="comment") {
      this.get(input.id);
      if (!input.body.trim() && !input.images.length) throw new HttpError(400,"请输入评论或添加图片。");
    }
    this.limits.consume(input.op+":"+account,input.op==="create"?10:30,3600_000);
    const images=await prepareImages(input.images);
    if (authorized && !authorized()) throw new HttpError(403,"登录状态已变更。");
    return this.db.transaction(()=>{
      if (input.op==="comment") {
        const wish = this.get(input.id);
        const comment = randomUUID();
        this.db.prepare("INSERT INTO wish_comments (id,wish,account,body,created) VALUES (?,?,?,?,?)")
          .run(comment,wish.id,account,input.body.trim(),Date.now());
        const insert = this.db.prepare("INSERT INTO wish_comment_images (comment,position,jpeg,thumbnail) VALUES (?,?,?,?)");
        images.forEach(({jpeg,thumbnail},i) => insert.run(comment,i,jpeg,thumbnail));
        return this.comments(wish.id,0);
      }
      const id=input.op==="edit"?input.id:randomUUID();
      if (input.op==="edit") {
        this.editable(id,account);
        this.db.prepare("UPDATE wishes SET title=?,body=? WHERE id=?").run(input.title,input.body,id);
        this.db.prepare("DELETE FROM wish_images WHERE wish=?").run(id);
      } else this.db.prepare("INSERT INTO wishes (id,owner,title,body,created) VALUES (?,?,?,?,?)").run(id,account,input.title,input.body,Date.now());
      const insert=this.db.prepare("INSERT INTO wish_images (wish,position,jpeg,thumbnail) VALUES (?,?,?,?)");
      images.forEach(({jpeg,thumbnail},i)=>insert.run(id,i,jpeg,thumbnail));
      return {id};
    }).immediate();
  }

  moderate(id: string, body: unknown, actor: string) {
    const action = moderation.parse(body);
    return this.db.transaction(()=>{
      const w=this.get(id,true), now=Date.now();
      let updated=id;
      switch(action.op) {
        case "visibility":
          this.db.prepare("UPDATE wishes SET hidden=? WHERE id=?").run(Number(action.hidden),id);
          break;
        case "delete":
          this.db.prepare("DELETE FROM wishes WHERE id=?").run(id);
          break;
        case "merge": {
          const target=this.get(action.target);
          if (id===target.id || w.hidden) throw new HttpError(400,"请选择其他公开的愿望。");
          // Prefer the existing vote on the destination. Never transfer a self-vote.
          this.db.prepare(`INSERT OR IGNORE INTO wish_votes (wish,account,value)
            SELECT ?,account,value FROM wish_votes WHERE wish=? AND account!=?`).run(target.id,id,target.owner);
          this.db.prepare("UPDATE wish_replies SET wish=? WHERE wish=?").run(target.id,id);
          this.db.prepare("UPDATE wish_comments SET wish=? WHERE wish=?").run(target.id,id);
          this.db.prepare("DELETE FROM wishes WHERE id=?").run(id);
          updated=target.id;
          break;
        }
        case "removeReply":
          if (!this.db.prepare("DELETE FROM wish_replies WHERE id=? AND wish=?").run(action.id,id).changes)
            throw new HttpError(404,"回应已不存在。");
          break;
        case "update": {
          const version=action.stage==="done"?action.version:"";
          if (action.replyId) {
            if (!action.reply) throw new HttpError(400,"回应内容不能为空。");
            if (!this.db.prepare("UPDATE wish_replies SET text=?,edited=? WHERE id=? AND wish=?").run(action.reply,now,action.replyId,id).changes)
              throw new HttpError(404,"回应已不存在。");
          } else if (action.reply) this.db.prepare("INSERT INTO wish_replies (id,wish,text,created) VALUES (?,?,?,?)").run(randomUUID(),id,action.reply,now);
          else if (w.stage===action.stage && w.version===version) return {id};
          this.db.prepare(`UPDATE wishes SET stage=?,version=?,completed=CASE WHEN ?='done' THEN COALESCE(completed,?) END WHERE id=?`)
            .run(action.stage,version,action.stage,now,id);
          break;
        }
      }
      if (action.op==="merge" || action.op==="update" || action.op==="removeReply")
        this.db.prepare("UPDATE wishes SET unread=1,changed=? WHERE id=?").run(now,updated);
      this.db.prepare("INSERT INTO cloud_audit(at,account_id,action,resource_id,actor) VALUES (?,?,?,?,?)")
        .run(now,w.owner,"admin.wish."+action.op,updated===id?id:id+":"+updated,actor);
      return {id:updated};
    }).immediate();
  }
}
