-- Wallet address ownership proof.
-- 1. EVM addresses are stored lowercase, and an address belongs to one account only.
--    If two accounts already hold the same address (in any letter case), the unique index below
--    fails with "UNIQUE constraint failed: users.address" BEFORE any other change is made, and no
--    row is dropped or rewritten except the lowercasing. Resolve the duplicates by hand first:
--      SELECT lower(address) AS a, group_concat(id) FROM users WHERE address IS NOT NULL
--      GROUP BY lower(address) HAVING count(*) > 1;
-- 2. Addresses saved before this migration were never proven, so address_verified_at starts
--    null for everyone: access rules ignore an address until its owner signs a challenge.

UPDATE "users" SET "address" = lower("address") WHERE "address" LIKE '0x%' OR "address" LIKE '0X%';

-- CreateIndex
CREATE UNIQUE INDEX "users_address_key" ON "users"("address");

-- AlterTable
ALTER TABLE "users" ADD COLUMN "address_verified_at" DATETIME;

-- CreateTable
CREATE TABLE "address_challenges" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "user_id" INTEGER NOT NULL,
    "address" TEXT NOT NULL,
    "nonce" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "expires_at" DATETIME NOT NULL,
    "used_at" DATETIME,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "address_challenges_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "address_challenges_nonce_key" ON "address_challenges"("nonce");

-- CreateIndex
CREATE INDEX "address_challenges_user_id_idx" ON "address_challenges"("user_id");
