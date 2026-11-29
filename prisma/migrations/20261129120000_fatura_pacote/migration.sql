-- AlterTable
ALTER TABLE "Fatura" ADD COLUMN     "contratoId" TEXT,
ADD COLUMN     "produto" TEXT;

-- CreateIndex
CREATE INDEX "Fatura_contaId_produto_contratoId_idx" ON "Fatura"("contaId", "produto", "contratoId");
