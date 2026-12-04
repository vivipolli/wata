-- Escrow v3.2: the number of periods an agreement may open, fixed by the admin in createAgreement.
-- Null for agreements created before v3.2.

-- AlterTable
ALTER TABLE "agreements" ADD COLUMN "period_count" INTEGER;
