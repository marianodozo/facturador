-- CreateEnum
CREATE TYPE "MedioPago" AS ENUM ('TRANSFERENCIA', 'EFECTIVO', 'CHEQUE', 'DEBITO_AUTOMATICO', 'TARJETA', 'OTRO');

-- CreateTable
CREATE TABLE "Cobro" (
    "id" TEXT NOT NULL,
    "clienteId" TEXT NOT NULL,
    "fecha" TIMESTAMP(3) NOT NULL,
    "medio" "MedioPago" NOT NULL DEFAULT 'TRANSFERENCIA',
    "importe" DECIMAL(18,2) NOT NULL,
    "moneda" TEXT NOT NULL DEFAULT 'PES',
    "cotizacion" DECIMAL(18,6) NOT NULL DEFAULT 1,
    "referencia" TEXT,
    "notas" TEXT,
    "anuladoAt" TIMESTAMP(3),
    "anuladoById" TEXT,
    "motivoAnulacion" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Cobro_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CobroImputacion" (
    "id" TEXT NOT NULL,
    "cobroId" TEXT NOT NULL,
    "comprobanteId" TEXT NOT NULL,
    "importe" DECIMAL(18,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CobroImputacion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Cobro_clienteId_fecha_idx" ON "Cobro"("clienteId", "fecha");

-- CreateIndex
CREATE INDEX "Cobro_anuladoAt_idx" ON "Cobro"("anuladoAt");

-- CreateIndex
CREATE INDEX "CobroImputacion_comprobanteId_idx" ON "CobroImputacion"("comprobanteId");

-- CreateIndex
CREATE UNIQUE INDEX "CobroImputacion_cobroId_comprobanteId_key" ON "CobroImputacion"("cobroId", "comprobanteId");

-- AddForeignKey
ALTER TABLE "Cobro" ADD CONSTRAINT "Cobro_clienteId_fkey" FOREIGN KEY ("clienteId") REFERENCES "Cliente"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cobro" ADD CONSTRAINT "Cobro_anuladoById_fkey" FOREIGN KEY ("anuladoById") REFERENCES "Usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cobro" ADD CONSTRAINT "Cobro_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CobroImputacion" ADD CONSTRAINT "CobroImputacion_cobroId_fkey" FOREIGN KEY ("cobroId") REFERENCES "Cobro"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CobroImputacion" ADD CONSTRAINT "CobroImputacion_comprobanteId_fkey" FOREIGN KEY ("comprobanteId") REFERENCES "Comprobante"("id") ON DELETE CASCADE ON UPDATE CASCADE;
