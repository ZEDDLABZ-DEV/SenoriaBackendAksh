import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { assertUuid } from "../domain/ids";
import { notFound, validation } from "../lib/errors";
import { prisma } from "../lib/prisma";
import { pageMeta } from "../validation/common";
import {
  absoluteMediaUrl,
  MAX_COMMUNITY_PHOTOS,
  saveCommunityPhoto,
  toStoredPhotoUrl,
  tryDeleteCommunityPhoto,
} from "./mediaStorage.service";

type PostRow = {
  id: string;
  title: string;
  description: string;
  eventDate: Date | null;
  published: boolean;
  createdAt: Date;
  updatedAt: Date;
  photos: Array<{ id: string; url: string; sortOrder: number }>;
};

function serializePost(row: PostRow, req?: Request) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    eventDate: row.eventDate ? row.eventDate.toISOString().slice(0, 10) : null,
    published: row.published,
    photos: row.photos
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((photo) => ({
        id: photo.id,
        url: absoluteMediaUrl(photo.url, req),
        sortOrder: photo.sortOrder,
      })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const photoSelect = {
  id: true,
  url: true,
  sortOrder: true,
} as const;

const postInclude = {
  photos: {
    orderBy: { sortOrder: "asc" as const },
    select: photoSelect,
  },
};

function normalizePhotoUrls(photoUrls: string[]): string[] {
  if (photoUrls.length > MAX_COMMUNITY_PHOTOS) {
    throw validation(`At most ${MAX_COMMUNITY_PHOTOS} photos are allowed`, {
      photoUrls: [`At most ${MAX_COMMUNITY_PHOTOS} photos are allowed`],
    });
  }
  return photoUrls.map(toStoredPhotoUrl);
}

export async function uploadCommunityPhotos(files: Express.Multer.File[], req?: Request) {
  if (!files || files.length === 0) {
    throw validation("Upload at least one photo", { photos: ["Upload at least one photo"] });
  }
  if (files.length > MAX_COMMUNITY_PHOTOS) {
    throw validation(`Upload at most ${MAX_COMMUNITY_PHOTOS} photos`, {
      photos: [`Upload at most ${MAX_COMMUNITY_PHOTOS} photos`],
    });
  }

  const photos = [];
  for (const file of files) {
    const saved = await saveCommunityPhoto(file);
    photos.push({
      url: absoluteMediaUrl(saved.url, req),
      path: saved.url,
      fileName: saved.fileName,
    });
  }
  return { photos };
}

export async function listCommunityPostsAdmin(
  input: { page: number; pageSize: number; search: string; published?: boolean },
  req?: Request,
) {
  const where = {
    ...(input.published === undefined ? {} : { published: input.published }),
    ...(input.search
      ? {
          OR: [
            { title: { contains: input.search, mode: "insensitive" as const } },
            { description: { contains: input.search, mode: "insensitive" as const } },
          ],
        }
      : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.communityPost.count({ where }),
    prisma.communityPost.findMany({
      where,
      include: postInclude,
      orderBy: [{ eventDate: "desc" }, { createdAt: "desc" }],
      skip: (input.page - 1) * input.pageSize,
      take: input.pageSize,
    }),
  ]);

  return {
    items: rows.map((row) => serializePost(row, req)),
    meta: pageMeta(input.page, input.pageSize, total),
  };
}

export async function listPublishedCommunityPosts(
  input: { page: number; pageSize: number; search: string },
  req?: Request,
) {
  return listCommunityPostsAdmin({ ...input, published: true }, req);
}

export async function getCommunityPostAdmin(id: string, req?: Request) {
  assertUuid(id);
  const row = await prisma.communityPost.findUnique({
    where: { id },
    include: postInclude,
  });
  if (!row) {
    throw notFound();
  }
  return serializePost(row, req);
}

export async function getPublishedCommunityPost(id: string, req?: Request) {
  assertUuid(id);
  const row = await prisma.communityPost.findFirst({
    where: { id, published: true },
    include: postInclude,
  });
  if (!row) {
    throw notFound();
  }
  return serializePost(row, req);
}

export async function createCommunityPost(
  input: {
    title: string;
    description: string;
    eventDate?: string | null;
    published: boolean;
    photoUrls: string[];
  },
  req?: Request,
) {
  const photoUrls = normalizePhotoUrls(input.photoUrls);
  const id = randomUUID();
  const row = await prisma.communityPost.create({
    data: {
      id,
      title: input.title,
      description: input.description,
      eventDate: input.eventDate ? new Date(`${input.eventDate}T00:00:00.000Z`) : null,
      published: input.published,
      photos: {
        create: photoUrls.map((url, index) => ({
          id: randomUUID(),
          url,
          sortOrder: index,
        })),
      },
    },
    include: postInclude,
  });
  return serializePost(row, req);
}

export async function updateCommunityPost(
  id: string,
  input: {
    title?: string;
    description?: string;
    eventDate?: string | null;
    published?: boolean;
    photoUrls?: string[];
  },
  req?: Request,
) {
  assertUuid(id);
  const current = await prisma.communityPost.findUnique({
    where: { id },
    include: postInclude,
  });
  if (!current) {
    throw notFound();
  }

  const nextPhotoUrls = input.photoUrls === undefined ? undefined : normalizePhotoUrls(input.photoUrls);
  const removedUrls =
    nextPhotoUrls === undefined
      ? []
      : current.photos
          .map((photo) => photo.url)
          .filter((url) => !nextPhotoUrls.includes(url) && !nextPhotoUrls.includes(absoluteMediaUrl(url)));

  const row = await prisma.$transaction(async (tx) => {
    if (nextPhotoUrls !== undefined) {
      await tx.communityPostPhoto.deleteMany({ where: { postId: id } });
      if (nextPhotoUrls.length > 0) {
        await tx.communityPostPhoto.createMany({
          data: nextPhotoUrls.map((url, index) => ({
            id: randomUUID(),
            postId: id,
            url,
            sortOrder: index,
          })),
        });
      }
    }

    return tx.communityPost.update({
      where: { id },
      data: {
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.eventDate !== undefined
          ? { eventDate: input.eventDate ? new Date(`${input.eventDate}T00:00:00.000Z`) : null }
          : {}),
        ...(input.published !== undefined ? { published: input.published } : {}),
      },
      include: postInclude,
    });
  });

  for (const url of removedUrls) {
    await tryDeleteCommunityPhoto(url);
  }

  return serializePost(row, req);
}

export async function deleteCommunityPost(id: string): Promise<void> {
  assertUuid(id);
  const current = await prisma.communityPost.findUnique({
    where: { id },
    include: { photos: { select: { url: true } } },
  });
  if (!current) {
    throw notFound();
  }
  await prisma.communityPost.delete({ where: { id } });
  for (const photo of current.photos) {
    await tryDeleteCommunityPhoto(photo.url);
  }
}
