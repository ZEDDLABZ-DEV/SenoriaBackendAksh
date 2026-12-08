import { afterAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { auth, createUser, PASSWORD, prepare, restoreClock, testApp } from "./helpers";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO5X2ZkAAAAASUVORK5CYII=",
  "base64",
);

describe("community posts", () => {
  const app = testApp();

  beforeEach(async () => {
    await prepare();
  });

  afterAll(() => {
    restoreClock();
  });

  async function adminToken() {
    const admin = await createUser({
      role: "ADMIN",
      email: "community.admin@example.com",
      firstName: "Ada",
      lastName: "Admin",
    });
    const response = await request(app).post("/api/v1/auth/login").send({
      email: admin.email,
      password: PASSWORD,
    });
    return { admin, token: response.body.data.accessToken as string };
  }

  it("uploads photos, creates a draft, publishes it, and serves it publicly", async () => {
    const { token } = await adminToken();

    const uploaded = await request(app)
      .post("/api/v1/community-posts/uploads")
      .set(auth(token))
      .attach("photos", TINY_PNG, { filename: "event.png", contentType: "image/png" });
    expect(uploaded.status).toBe(200);
    expect(uploaded.body.data.photos).toHaveLength(1);
    expect(uploaded.body.data.photos[0].url).toMatch(/\/media\/community\/.+\.png$/);

    const photoUrl = uploaded.body.data.photos[0].url as string;
    const mediaPath = uploaded.body.data.photos[0].path as string;

    const media = await request(app).get(mediaPath);
    expect(media.status).toBe(200);
    expect(media.headers["content-type"]).toMatch(/image\/png/);

    const created = await request(app)
      .post("/api/v1/community-posts")
      .set(auth(token))
      .send({
        title: "Spring picnic",
        description: "Families and caregivers at the park.",
        eventDate: "2026-04-12",
        published: false,
        photoUrls: [photoUrl],
      });
    expect(created.status).toBe(200);
    expect(created.body.data).toMatchObject({
      title: "Spring picnic",
      description: "Families and caregivers at the park.",
      eventDate: "2026-04-12",
      published: false,
    });
    expect(created.body.data.photos).toHaveLength(1);

    const hidden = await request(app).get("/api/v1/public/community-posts");
    expect(hidden.status).toBe(200);
    expect(hidden.body.data.items).toEqual([]);

    const published = await request(app)
      .put(`/api/v1/community-posts/${created.body.data.id}`)
      .set(auth(token))
      .send({ published: true });
    expect(published.status).toBe(200);
    expect(published.body.data.published).toBe(true);

    const publicList = await request(app).get("/api/v1/public/community-posts");
    expect(publicList.status).toBe(200);
    expect(publicList.body.data.items).toHaveLength(1);
    expect(publicList.body.data.items[0].title).toBe("Spring picnic");

    const publicDetail = await request(app).get(
      `/api/v1/public/community-posts/${created.body.data.id}`,
    );
    expect(publicDetail.status).toBe(200);
    expect(publicDetail.body.data.photos[0].url).toContain("/media/community/");

    const adminList = await request(app)
      .get("/api/v1/community-posts?published=true")
      .set(auth(token));
    expect(adminList.status).toBe(200);
    expect(adminList.body.data.items).toHaveLength(1);

    const removed = await request(app)
      .delete(`/api/v1/community-posts/${created.body.data.id}`)
      .set(auth(token));
    expect(removed.status).toBe(200);

    const gone = await request(app).get(`/api/v1/public/community-posts/${created.body.data.id}`);
    expect(gone.status).toBe(404);
  });

  it("rejects create without photos and blocks caregivers from admin routes", async () => {
    const { token } = await adminToken();
    const missingPhotos = await request(app)
      .post("/api/v1/community-posts")
      .set(auth(token))
      .send({
        title: "No photos",
        description: "Should fail",
        published: true,
        photoUrls: [],
      });
    expect(missingPhotos.status).toBe(422);

    const caregiver = await createUser({
      role: "CAREGIVER",
      email: "community.caregiver@example.com",
    });
    const login = await request(app).post("/api/v1/auth/login").send({
      email: caregiver.email,
      password: PASSWORD,
    });
    const blocked = await request(app)
      .get("/api/v1/community-posts")
      .set(auth(login.body.data.accessToken));
    expect(blocked.status).toBe(403);
  });
});
