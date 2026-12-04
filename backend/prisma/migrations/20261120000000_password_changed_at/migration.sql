-- Sessions end when the password changes: tokens issued before password_changed_at are refused.
-- Null (every existing account) means the password never changed since this column existed.

-- AlterTable
ALTER TABLE "users" ADD COLUMN "password_changed_at" DATETIME;
