import multer from "multer";
import type { NextFunction, Request, Response } from "express";
import { validation } from "../lib/errors";
import {
  isAllowedImageMime,
  MAX_COMMUNITY_PHOTO_BYTES,
  MAX_COMMUNITY_PHOTOS,
} from "../services/mediaStorage.service";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: MAX_COMMUNITY_PHOTOS,
    fileSize: MAX_COMMUNITY_PHOTO_BYTES,
  },
  fileFilter(_req, file, cb) {
    if (!isAllowedImageMime(file.mimetype)) {
      cb(
        validation("Only JPEG, PNG, and WebP images are allowed", {
          photos: ["Only JPEG, PNG, and WebP images are allowed"],
        }),
      );
      return;
    }
    cb(null, true);
  },
});

export const communityPhotosUpload = upload.array("photos", MAX_COMMUNITY_PHOTOS);

export function handleCommunityUploadErrors(
  error: unknown,
  _req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (error instanceof multer.MulterError) {
    if (error.code === "LIMIT_FILE_SIZE") {
      next(
        validation("Each photo must be at most 5MB", {
          photos: ["Each photo must be at most 5MB"],
        }),
      );
      return;
    }
    if (error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE") {
      next(
        validation(`Upload at most ${MAX_COMMUNITY_PHOTOS} photos`, {
          photos: [`Upload at most ${MAX_COMMUNITY_PHOTOS} photos`],
        }),
      );
      return;
    }
    next(validation(error.message, { photos: [error.message] }));
    return;
  }
  next(error);
}
