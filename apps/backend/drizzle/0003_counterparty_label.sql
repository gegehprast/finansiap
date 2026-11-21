ALTER TABLE "transactions" ADD COLUMN "counterparty_label" text;
--> statement-breakpoint
-- Existing transactions keep showing the name they were saved with.
UPDATE "transactions" SET "counterparty_label" = c."name" FROM "counterparties" c WHERE c."id" = "transactions"."counterparty_id";
