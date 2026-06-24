-- AlterTable
ALTER TABLE "EmailTriage" ADD COLUMN "primaryLabel" TEXT;
ALTER TABLE "EmailTriage" ADD COLUMN "secondaryLabelsJson" TEXT;
ALTER TABLE "EmailTriage" ADD COLUMN "tasksJson" TEXT;
ALTER TABLE "EmailTriage" ADD COLUMN "followUpJson" TEXT;
