-- CreateTable
CREATE TABLE "managed_civic_panel_plan" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "organization_slug" TEXT NOT NULL,
    "invite_message" TEXT NOT NULL,
    "consent_version" TEXT NOT NULL,
    "first_send_date" DATE NOT NULL,
    "created_by_user_id" INTEGER,

    CONSTRAINT "managed_civic_panel_plan_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "managed_civic_panel_plan_organization_slug_key" ON "managed_civic_panel_plan"("organization_slug");

-- AddForeignKey
ALTER TABLE "managed_civic_panel_plan" ADD CONSTRAINT "managed_civic_panel_plan_organization_slug_fkey" FOREIGN KEY ("organization_slug") REFERENCES "organization"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "managed_civic_panel_plan" ADD CONSTRAINT "managed_civic_panel_plan_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

