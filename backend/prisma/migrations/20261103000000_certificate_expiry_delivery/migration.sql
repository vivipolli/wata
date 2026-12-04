-- Certificate schedule expiration and delivery to the producer.
-- schedule_expires_at: expiration_time given to the scheduled mint (null for rows scheduled before this
--   migration: their schedules were created without one, so the ledger default applied).
-- delivery_transaction_id / delivered_at: transfer of the minted serial from the treasury to the producer.

-- AlterTable
ALTER TABLE "certificates" ADD COLUMN "schedule_expires_at" DATETIME;
ALTER TABLE "certificates" ADD COLUMN "delivery_transaction_id" TEXT;
ALTER TABLE "certificates" ADD COLUMN "delivered_at" DATETIME;
