import cors from "cors";
import express, { type Request } from "express";
import { resolve } from "node:path";
import { serve, setup } from "swagger-ui-express";
import { config } from "./config";
import { openApiDocument } from "./docs/openapi";
import { asyncHandler } from "./http/asyncHandler";
import { logInfo } from "./lib/logger";
import { prisma } from "./lib/prisma";
import { errorHandler, notFoundHandler } from "./middleware/errorHandler";
import { apiRouter } from "./routes/api";
import { ensureCommunityUploadRoot, isS3MediaEnabled } from "./services/mediaStorage.service";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(
    cors({
      origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
      credentials: false,
    }),
  );
  app.use(
    express.json({
      limit: "1mb",
      verify(req, _res, buf) {
        const path = (req.url || "").split("?")[0];
        if (path === "/api/v1/webhooks/meta/leads") {
          (req as Request & { rawBody?: Buffer }).rawBody = buf;
        }
      },
    }),
  );
  app.use(express.urlencoded({ extended: false, limit: "1mb" }));
  app.use((req, res, next) => {
    const started = Date.now();
    const path = req.originalUrl.split("?")[0];
    res.on("finish", () => {
      logInfo("request", {
        method: req.method,
        path,
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  });

  const apiDocument = openApiDocument();
  app.get("/openapi.json", (_req, res) => {
    res.json(apiDocument);
  });
  app.use(
    "/docs",
    serve,
    setup(apiDocument, {
      customSiteTitle: "Senoria API",
      swaggerOptions: { persistAuthorization: true },
    }),
  );

  app.get(
    "/health",
    asyncHandler(async (_req, res) => {
      try {
        await prisma.$queryRaw`SELECT 1`;
      } catch {
        res.status(503).json({ status: "error", database: "down" });
        return;
      }
      res.status(200).json({ status: "ok", database: "up" });
    }),
  );

  if (!isS3MediaEnabled()) {
    ensureCommunityUploadRoot();
    app.use(
      "/media/community",
      express.static(resolve(process.cwd(), config.mediaUploadDir, "community"), {
        fallthrough: false,
        index: false,
        maxAge: config.nodeEnv === "production" ? "7d" : 0,
      }),
    );
  }

  app.use("/api/v1", apiRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
