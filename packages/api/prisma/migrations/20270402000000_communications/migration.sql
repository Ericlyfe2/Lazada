-- CreateEnum
CREATE TYPE "CommunicationChannel" AS ENUM ('WHATSAPP', 'VOICE', 'PUSH', 'RETRIES');

-- AlterEnum
ALTER TYPE "NotificationStatus" ADD VALUE 'CANCELLED';

-- CreateTable
CREATE TABLE "communication_channels" (
    "channel" "CommunicationChannel" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "verified_at" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "last_error" TEXT,
    "last_error_at" TIMESTAMP(3),
    "details" JSONB,
    "lease_until" TIMESTAMP(3),
    "updated_by" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "communication_channels_pkey" PRIMARY KEY ("channel")
);

-- CreateTable
CREATE TABLE "communication_runs" (
    "id" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "ok" BOOLEAN,
    "summary" JSONB,
    "error" TEXT,

    CONSTRAINT "communication_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "whatsapp_outbound" (
    "id" TEXT NOT NULL,
    "to" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "support_message_id" TEXT,
    "ticket_id" TEXT,
    "body" TEXT NOT NULL,
    "wa_message_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_outbound_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "communication_runs_started_at_idx" ON "communication_runs"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_outbound_support_message_id_key" ON "whatsapp_outbound"("support_message_id");

-- CreateIndex
CREATE UNIQUE INDEX "whatsapp_outbound_wa_message_id_key" ON "whatsapp_outbound"("wa_message_id");

-- CreateIndex
CREATE INDEX "whatsapp_outbound_status_next_attempt_at_idx" ON "whatsapp_outbound"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "whatsapp_outbound_created_at_idx" ON "whatsapp_outbound"("created_at");

