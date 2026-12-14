CREATE TABLE "signup_sources" (
  "userId" TEXT NOT NULL PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "source" TEXT, "medium" TEXT, "campaign" TEXT, "referrer" TEXT,
  "entryPath" TEXT NOT NULL,
  "captureRoute" TEXT NOT NULL CHECK ("captureRoute" IN ('url', 'session')),
  "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
