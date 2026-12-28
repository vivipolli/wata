-- Escrow v3.2 reopening: the manager's written reason stays here; only its SHA-256 goes on-chain.
-- Null for the approve and reject decisions.

-- AlterTable
ALTER TABLE "decision_documents" ADD COLUMN "reason_text" TEXT;
ALTER TABLE "decision_documents" ADD COLUMN "reason_hash" TEXT;
