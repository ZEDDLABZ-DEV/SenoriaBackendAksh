-- Per-user Microsoft calendar connections. No vendor is contacted.

CREATE TABLE "microsoft_calendar_connections" (
    "user_id" UUID NOT NULL,
    "refresh_token" TEXT NOT NULL,
    "account_email" TEXT NOT NULL,
    "connected_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sync_error" TEXT,

    CONSTRAINT "microsoft_calendar_connections_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "microsoft_calendar_connections"
  ADD CONSTRAINT "microsoft_calendar_connections_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "sales_meetings" ADD COLUMN "calendar_user_id" UUID;

ALTER TABLE "sales_meetings"
  ADD CONSTRAINT "sales_meetings_calendar_user_id_fkey"
  FOREIGN KEY ("calendar_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "sales_meetings_calendar_user_id_idx" ON "sales_meetings"("calendar_user_id");
