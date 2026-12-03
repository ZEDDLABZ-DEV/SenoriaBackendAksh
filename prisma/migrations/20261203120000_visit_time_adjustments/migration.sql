-- Admin corrections for one completed day's scheduled window, check-in, and
-- completion time. The daily visit is updated. This history keeps the previous
-- values. The appointment's own start and end stay as booked.

ALTER TABLE "appointment_daily_visits" ADD COLUMN "scheduled_start_time" TEXT;
ALTER TABLE "appointment_daily_visits" ADD COLUMN "scheduled_end_time" TEXT;

ALTER TABLE "appointment_daily_visits" ADD CONSTRAINT "appointment_daily_visits_scheduled_window_check" CHECK (
    ("scheduled_start_time" IS NULL AND "scheduled_end_time" IS NULL)
    OR (
        "scheduled_start_time" IS NOT NULL
        AND "scheduled_end_time" IS NOT NULL
        AND "scheduled_end_time" > "scheduled_start_time"
    )
);

CREATE TABLE "visit_time_adjustments" (
    "id" UUID NOT NULL,
    "daily_visit_id" UUID NOT NULL,
    "previous_scheduled_start_time" TEXT,
    "previous_scheduled_end_time" TEXT,
    "scheduled_start_time" TEXT,
    "scheduled_end_time" TEXT,
    "previous_check_in_at" TIMESTAMPTZ(6),
    "previous_check_out_at" TIMESTAMPTZ(6),
    "check_in_at" TIMESTAMPTZ(6),
    "check_out_at" TIMESTAMPTZ(6),
    "reason" TEXT NOT NULL,
    "admin_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "visit_time_adjustments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "visit_time_adjustments_daily_visit_id_created_at_idx" ON "visit_time_adjustments"("daily_visit_id", "created_at");

ALTER TABLE "visit_time_adjustments" ADD CONSTRAINT "visit_time_adjustments_daily_visit_id_fkey" FOREIGN KEY ("daily_visit_id") REFERENCES "appointment_daily_visits"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "visit_time_adjustments" ADD CONSTRAINT "visit_time_adjustments_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
