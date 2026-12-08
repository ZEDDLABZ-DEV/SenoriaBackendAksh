-- Community posts for the public website gallery.

CREATE TABLE "community_posts" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "event_date" DATE,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "community_posts_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "community_post_photos" (
    "id" UUID NOT NULL,
    "post_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "community_post_photos_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "community_posts_published_event_date_idx" ON "community_posts"("published", "event_date");
CREATE INDEX "community_posts_created_at_idx" ON "community_posts"("created_at");
CREATE INDEX "community_post_photos_post_id_sort_order_idx" ON "community_post_photos"("post_id", "sort_order");

ALTER TABLE "community_post_photos"
  ADD CONSTRAINT "community_post_photos_post_id_fkey"
  FOREIGN KEY ("post_id") REFERENCES "community_posts"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
