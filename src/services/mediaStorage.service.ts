import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createWriteStream, existsSync, mkdirSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import type { Request } from "express";
import { config } from "../config";
import { validation } from "../lib/errors";
import { logError } from "../lib/logger";

const ALLOWED_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

export const COMMUNITY_MEDIA_PREFIX = "/media/community";
export const MAX_COMMUNITY_PHOTOS = 10;
export const MAX_COMMUNITY_PHOTO_BYTES = 5 * 1024 * 1024;

let s3Client: S3Client | null = null;

export function isS3MediaEnabled(): boolean {
  return config.s3.enabled;
}

function getS3Client(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({
      region: config.s3.region,
      credentials: {
        accessKeyId: config.s3.accessKeyId,
        secretAccessKey: config.s3.secretAccessKey,
      },
    });
  }
  return s3Client;
}

export function communityUploadRoot(): string {
  return resolve(process.cwd(), config.mediaUploadDir, "community");
}

export function ensureCommunityUploadRoot(): string {
  const root = communityUploadRoot();
  if (!existsSync(root)) {
    mkdirSync(root, { recursive: true });
  }
  return root;
}

export function extensionForMime(mime: string): string {
  const ext = ALLOWED_MIME[mime];
  if (!ext) {
    throw validation("Only JPEG, PNG, and WebP images are allowed", {
      photos: ["Only JPEG, PNG, and WebP images are allowed"],
    });
  }
  return ext;
}

export function isAllowedImageMime(mime: string): boolean {
  return Object.prototype.hasOwnProperty.call(ALLOWED_MIME, mime);
}

export function publicBaseUrlFromRequest(req?: Request): string {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl;
  }
  if (!req) {
    return "";
  }
  const proto = (req.get("x-forwarded-proto") ?? req.protocol ?? "http").split(",")[0].trim();
  const host = (req.get("x-forwarded-host") ?? req.get("host") ?? "").split(",")[0].trim();
  if (!host) {
    return "";
  }
  return `${proto}://${host}`;
}

export function absoluteMediaUrl(pathOrUrl: string, req?: Request): string {
  const value = pathOrUrl.trim();
  if (/^https?:\/\//i.test(value)) {
    return value;
  }
  const path = value.startsWith("/") ? value : `/${value}`;
  const base = publicBaseUrlFromRequest(req);
  return base ? `${base}${path}` : path;
}

function s3ObjectKey(fileName: string): string {
  const prefix = config.s3.keyPrefix.replace(/^\/+|\/+$/g, "");
  return prefix ? `${prefix}/${fileName}` : fileName;
}

function s3PublicUrlForKey(key: string): string {
  if (config.s3.publicBaseUrl) {
    return `${config.s3.publicBaseUrl}/${key}`;
  }
  return `https://${config.s3.bucket}.s3.${config.s3.region}.amazonaws.com/${key}`;
}

function isOurS3Url(url: string): boolean {
  if (!isS3MediaEnabled()) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (config.s3.publicBaseUrl) {
      const base = new URL(config.s3.publicBaseUrl);
      return parsed.origin === base.origin && parsed.pathname.startsWith(`${base.pathname.replace(/\/$/, "")}/`);
    }
    const host = `${config.s3.bucket}.s3.${config.s3.region}.amazonaws.com`;
    const hostAlt = `${config.s3.bucket}.s3.amazonaws.com`;
    return parsed.hostname === host || parsed.hostname === hostAlt;
  } catch {
    return false;
  }
}

function s3KeyFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (config.s3.publicBaseUrl) {
      const base = new URL(config.s3.publicBaseUrl);
      if (parsed.origin !== base.origin) {
        return null;
      }
      const basePath = base.pathname.replace(/\/$/, "");
      if (!parsed.pathname.startsWith(`${basePath}/`) && parsed.pathname !== basePath) {
        return null;
      }
      return decodeURIComponent(parsed.pathname.slice(basePath.length).replace(/^\//, ""));
    }
    return decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return null;
  }
}

export function toStoredPhotoUrl(pathOrUrl: string): string {
  const value = pathOrUrl.trim();
  if (!value) {
    throw validation("photoUrls must not contain empty values", {
      photoUrls: ["photoUrls must not contain empty values"],
    });
  }
  if (value.startsWith(COMMUNITY_MEDIA_PREFIX + "/") || value.startsWith("/media/community/")) {
    return value.startsWith("/") ? value : `/${value}`;
  }
  if (/^https?:\/\//i.test(value)) {
    try {
      const parsed = new URL(value);
      if (parsed.pathname.startsWith(COMMUNITY_MEDIA_PREFIX + "/")) {
        return parsed.pathname;
      }
      return value;
    } catch {
      throw validation("photoUrls must be valid URLs", {
        photoUrls: ["photoUrls must be valid URLs"],
      });
    }
  }
  throw validation("photoUrls must be http(s) URLs or /media/community/... paths", {
    photoUrls: ["photoUrls must be http(s) URLs or /media/community/... paths"],
  });
}

async function saveCommunityPhotoLocal(
  file: Express.Multer.File,
  fileName: string,
): Promise<{ url: string; fileName: string }> {
  const root = ensureCommunityUploadRoot();
  const absolutePath = join(root, fileName);
  mkdirSync(dirname(absolutePath), { recursive: true });

  if (file.buffer) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(absolutePath, file.buffer);
  } else if (file.path) {
    const { rename } = await import("node:fs/promises");
    await rename(file.path, absolutePath);
  } else if (file.stream) {
    await pipeline(file.stream, createWriteStream(absolutePath));
  } else {
    throw validation("Uploaded file was empty", { photos: ["Uploaded file was empty"] });
  }

  return {
    fileName,
    url: `${COMMUNITY_MEDIA_PREFIX}/${fileName}`,
  };
}

async function saveCommunityPhotoS3(
  file: Express.Multer.File,
  fileName: string,
): Promise<{ url: string; fileName: string }> {
  if (!file.buffer) {
    throw validation("Uploaded file was empty", { photos: ["Uploaded file was empty"] });
  }

  const key = s3ObjectKey(fileName);
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: config.s3.bucket,
      Key: key,
      Body: file.buffer,
      ContentType: file.mimetype,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );

  return {
    fileName,
    url: s3PublicUrlForKey(key),
  };
}

export async function saveCommunityPhoto(file: Express.Multer.File): Promise<{ url: string; fileName: string }> {
  if (!isAllowedImageMime(file.mimetype)) {
    throw validation("Only JPEG, PNG, and WebP images are allowed", {
      photos: ["Only JPEG, PNG, and WebP images are allowed"],
    });
  }
  if (file.size > MAX_COMMUNITY_PHOTO_BYTES) {
    throw validation("Each photo must be at most 5MB", {
      photos: ["Each photo must be at most 5MB"],
    });
  }

  if (config.nodeEnv === "production" && !isS3MediaEnabled()) {
    throw validation("Photo uploads require S3 in production. Set S3_BUCKET and AWS credentials.", {
      photos: ["Photo uploads require S3 in production. Set S3_BUCKET and AWS credentials."],
    });
  }

  const ext = extensionForMime(file.mimetype);
  const fileName = `${randomUUID()}${ext}`;

  if (isS3MediaEnabled()) {
    return saveCommunityPhotoS3(file, fileName);
  }
  return saveCommunityPhotoLocal(file, fileName);
}

function tryDeleteLocalCommunityPhoto(url: string): void {
  try {
    const parsedPath = /^https?:\/\//i.test(url) ? new URL(url).pathname : url;
    if (!parsedPath.startsWith(COMMUNITY_MEDIA_PREFIX + "/")) {
      return;
    }
    const fileName = parsedPath.slice(COMMUNITY_MEDIA_PREFIX.length + 1);
    if (!fileName || fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) {
      return;
    }
    const absolutePath = join(communityUploadRoot(), fileName);
    if (existsSync(absolutePath)) {
      unlinkSync(absolutePath);
    }
  } catch {
    // Best-effort cleanup only.
  }
}

async function tryDeleteS3CommunityPhoto(url: string): Promise<void> {
  if (!isOurS3Url(url)) {
    return;
  }
  const key = s3KeyFromUrl(url);
  if (!key || key.includes("..")) {
    return;
  }
  try {
    await getS3Client().send(
      new DeleteObjectCommand({
        Bucket: config.s3.bucket,
        Key: key,
      }),
    );
  } catch (error) {
    logError("s3 delete failed", {
      key,
      name: error instanceof Error ? error.name : "Error",
    });
  }
}

/** Best-effort cleanup for local disk or S3 objects. */
export async function tryDeleteCommunityPhoto(url: string): Promise<void> {
  if (/^https?:\/\//i.test(url) && isS3MediaEnabled()) {
    await tryDeleteS3CommunityPhoto(url);
  }
  tryDeleteLocalCommunityPhoto(url);
}
