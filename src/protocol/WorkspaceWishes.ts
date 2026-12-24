import { z } from "zod";

export const WISH_IMAGE_LIMIT = 5 * 1024 * 1024;
// Account for the base64 envelope, UTF-8 description and signed device request.
export const WISH_BODY_LIMIT = 7 * 1024 * 1024;
export const wishStages = ["fresh", "plan", "making", "later", "done"] as const;
const id = z.uuid();
const content = {
  title: z.string().trim().min(1).max(60),
  body: z.string().trim().max(4000),
  images: z.array(z.string().startsWith("data:image/jpeg;base64,/9j/").max(23 + Math.ceil(WISH_IMAGE_LIMIT / 3) * 4)).max(3),
};
export const wishRequestSchema = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("list"), tab: z.enum(["open", "done", "mine"]), sort: z.enum(["hot", "new", "recent"]),
    search: z.string().trim().max(200), offset: z.int().min(0).max(10_000_000) }),
  z.strictObject({ op: z.literal("detail"), id }),
  z.strictObject({ op: z.literal("image"), id, position: z.int().min(0).max(2), commentId: id.optional() }),
  z.strictObject({ op: z.literal("comments"), id, offset: z.int().min(0).max(10_000_000) }),
  z.strictObject({ op: z.literal("comment"), id, body: content.body, images: content.images }),
  z.strictObject({ op: z.literal("unread") }),
  z.strictObject({ op: z.literal("create"), ...content }),
  z.strictObject({ op: z.literal("edit"), id, ...content }),
  z.strictObject({ op: z.literal("complete"), id }),
  z.strictObject({ op: z.literal("withdraw"), id }),
  z.strictObject({ op: z.literal("vote"), id, value: z.union([z.literal(1), z.literal(0), z.literal(-1)]) }),
]).refine(input => {
  if (!("images" in input)) return true;
  if (input.op === "comment" && !input.body && !input.images.length) return false;
  let total = 0;
  for (const url of input.images) {
    const encoded = url.slice(23);
    const bytes = Buffer.from(encoded, "base64");
    total += bytes.length;
    if (total > WISH_IMAGE_LIMIT || bytes.toString("base64") !== encoded) return false;
  }
  return true;
});
export type WishRequest = z.infer<typeof wishRequestSchema>;
export function guestWishRequest(input: WishRequest): boolean {
  return input.op === "image" || input.op === "detail" || input.op === "comments" || (input.op === "list" && input.tab !== "mine");
}
