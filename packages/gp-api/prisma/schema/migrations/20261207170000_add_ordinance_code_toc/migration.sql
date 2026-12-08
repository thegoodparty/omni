-- AlterTable
ALTER TABLE "ordinance_code_record" ADD COLUMN     "toc_source_run_id" TEXT;

-- CreateTable
CREATE TABLE "ordinance_code_toc_entry" (
    "ordinance_code_record_id" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "number" TEXT,

    CONSTRAINT "ordinance_code_toc_entry_pkey" PRIMARY KEY ("ordinance_code_record_id","ordinal")
);

-- AddForeignKey
ALTER TABLE "ordinance_code_toc_entry" ADD CONSTRAINT "ordinance_code_toc_entry_ordinance_code_record_id_fkey" FOREIGN KEY ("ordinance_code_record_id") REFERENCES "ordinance_code_record"("id") ON DELETE CASCADE ON UPDATE CASCADE;
