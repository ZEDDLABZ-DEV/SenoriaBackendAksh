import { z } from "zod";
import { validation } from "../lib/errors";
import { isoDateSchema, parsePageQuery, parseWithSchema } from "./common";
import { MAX_COMMUNITY_PHOTOS } from "../services/mediaStorage.service";

const photoUrlSchema = z
  .string()
  .trim()
  .min(1, "photoUrls must not contain empty values")
  .max(2048, "photoUrls entries must be at most 2048 characters");

export const communityPostWriteSchema = z
  .object({
    title: z
      .string({ required_error: "title is required" })
      .trim()
      .min(1, "title is required")
      .max(160, "title must be at most 160 characters"),
    description: z
      .string()
      .trim()
      .max(5000, "description must be at most 5000 characters")
      .optional()
      .default(""),
    eventDate: isoDateSchema.nullable().optional(),
    published: z.boolean().optional().default(false),
    photoUrls: z
      .array(photoUrlSchema)
      .min(1, "Add at least one photo")
      .max(MAX_COMMUNITY_PHOTOS, `At most ${MAX_COMMUNITY_PHOTOS} photos are allowed`),
  })
  .strict();

export const communityPostUpdateSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, "title is required")
      .max(160, "title must be at most 160 characters")
      .optional(),
    description: z
      .string()
      .trim()
      .max(5000, "description must be at most 5000 characters")
      .optional(),
    eventDate: isoDateSchema.nullable().optional(),
    published: z.boolean().optional(),
    photoUrls: z
      .array(photoUrlSchema)
      .min(1, "Add at least one photo")
      .max(MAX_COMMUNITY_PHOTOS, `At most ${MAX_COMMUNITY_PHOTOS} photos are allowed`)
      .optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.title !== undefined ||
      body.description !== undefined ||
      body.eventDate !== undefined ||
      body.published !== undefined ||
      body.photoUrls !== undefined,
    { message: "Provide at least one field to update" },
  );

export function parseCommunityPostWrite(body: unknown) {
  return parseWithSchema(communityPostWriteSchema, body);
}

export function parseCommunityPostUpdate(body: unknown) {
  return parseWithSchema(communityPostUpdateSchema, body);
}

export function parseCommunityPostListQuery(query: Record<string, unknown>) {
  const page = parsePageQuery(query, 20);
  let published: boolean | undefined;
  if (query.published !== undefined) {
    if (query.published === "true") {
      published = true;
    } else if (query.published === "false") {
      published = false;
    } else {
      throw validation("Validation failed", {
        published: ["published must be true or false"],
      });
    }
  }
  return { ...page, published };
}
