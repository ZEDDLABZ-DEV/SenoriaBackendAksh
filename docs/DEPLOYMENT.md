# Deployment

Run the API behind TLS. PostgreSQL must accept connections only from the API, not from the public internet or from either frontend.

## Process

1. Build: `npm ci`, then `npm run build`.
2. Set the environment from `.env.example`. Use a long random `JWT_SECRET` and a different long random `REFRESH_TOKEN_PEPPER`.
3. Set `NODE_ENV=production`, `DATABASE_URL`, and `CORS_ORIGINS` to the admin portal origin. Leave CORS empty if no browser client is deployed. The Flutter app does not need CORS.
4. Configure S3 for community photos (required in production). See **Community photo storage (S3)** below.
5. Apply migrations with `npm run db:migrate` (`prisma migrate deploy`). Take a database backup before the first migration against a database that already has caregiver data. The migration creates tables. It does not truncate them.
6. Create the first administrator with `npm run admin:bootstrap` and the `ADMIN_*` variables. Do not pass those variables on a command line that is recorded in shell history if you can avoid it; prefer a secret store. The command refuses to replace an existing administrator.
7. Start with `npm start`. The process listens on `PORT` (default 3000).

## Community photo storage (S3)

In production, community post uploads require S3. Local disk under `MEDIA_UPLOAD_DIR` is only for development and tests.

### 1. Create the bucket (AWS Console)

1. Open **S3 → Create bucket**.
2. Choose a unique name, e.g. `senoria-community-media`.
3. Region: prefer the same region as the API (e.g. `ca-central-1`).
4. **Block Public Access**: uncheck “Block all public access” only if the website will load images directly from the bucket or CloudFront. Keep Object Ownership as **Bucket owner enforced** (ACLs off).
5. Create the bucket.

### 2. Public read policy (bucket policy)

Allow public `s3:GetObject` only under the community prefix. Replace `BUCKET_NAME` and keep the prefix aligned with `S3_KEY_PREFIX` (default `community`):

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "PublicReadCommunityPhotos",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::BUCKET_NAME/community/*"
    }
  ]
}
```

Optional CORS on the bucket (needed if a browser uploads straight to S3; not required for the current API upload flow):

```json
[
  {
    "AllowedHeaders": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedOrigins": ["https://senoriaseniors.com", "https://www.senoriaseniors.com", "https://portal.senoriaseniors.com"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3000
  }
]
```

### 3. IAM user for the API

1. Create an IAM user (programmatic access only), e.g. `senoria-api-media`.
2. Attach an inline policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:PutObject", "s3:DeleteObject"],
      "Resource": "arn:aws:s3:::BUCKET_NAME/community/*"
    }
  ]
}
```

3. Create an access key. Store `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in the server secret store, not in git.

### 4. API environment variables

```bash
AWS_REGION=ca-central-1
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
S3_BUCKET=senoria-community-media
S3_KEY_PREFIX=community
# Optional CloudFront origin, no trailing slash:
# S3_PUBLIC_BASE_URL=https://d111111abcdef8.cloudfront.net
```

When all of `S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` are set, uploads go to S3 and photo URLs are absolute HTTPS links. The website and admin panel do not need code changes for that; they already use `photo.url`.

### 5. Optional CloudFront

Put CloudFront in front of the bucket for HTTPS + caching, then set `S3_PUBLIC_BASE_URL` to the distribution domain. Keep the bucket policy (or OAC) such that objects remain readable.

## Health and logs

`GET /health` checks PostgreSQL. Logs are single-line JSON with method, path, status, and duration. They do not include bodies, passwords, access tokens, or refresh tokens.

## Tokens and passwords

- Access tokens are HS256 JWTs and expire after 24 hours.
- Refresh tokens are random 32-byte values. Only their SHA-256 hash, keyed with `REFRESH_TOKEN_PEPPER`, is stored. They expire after 30 days and rotate on every refresh.
- Passwords are Argon2id (19 MiB memory, time cost 2) outside the test environment.
- Deactivating a user makes the next caregiver request and the next refresh return 401.

## What not to do

- Do not run `prisma migrate reset` or the test suite against the production database.
- Do not point `TEST_DATABASE_URL` at production. Tests refuse a URL that does not contain `test`, and they truncate the database they are given.
- Do not commit `.env`.
- Do not add a default administrator password.

## Mobile cutover

Change the caregiver app base URL only after the compatibility checklist in `docs/COMPATIBILITY.md` passes against this deployment. The app must send `cancellationReason` on cancel. It does not need to send `X-Timezone`. It needs `appointmentId` on check-in only when one caregiver has two scheduled appointments for the same client on the same date.
