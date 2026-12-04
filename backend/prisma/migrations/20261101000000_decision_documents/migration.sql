-- CoorRe decision documents prepared for the delegate wallet, kept for audit.

-- CreateTable
CREATE TABLE "decision_documents" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "agreement_id" INTEGER NOT NULL,
    "onchain_agreement_id" INTEGER NOT NULL,
    "period_id" INTEGER NOT NULL,
    "verdict" TEXT NOT NULL,
    "delegate" TEXT NOT NULL,
    "mandate_id" TEXT NOT NULL,
    "gate" TEXT NOT NULL,
    "evidence_hash" TEXT NOT NULL,
    "document_json" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "transaction_hash" TEXT,
    "executed_on_escrow" BOOLEAN,
    "created_by" INTEGER NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "anchored_at" DATETIME
);

-- CreateIndex
CREATE UNIQUE INDEX "decision_documents_evidence_hash_key" ON "decision_documents"("evidence_hash");

-- CreateIndex
CREATE INDEX "decision_documents_agreement_id_period_id_idx" ON "decision_documents"("agreement_id", "period_id");
