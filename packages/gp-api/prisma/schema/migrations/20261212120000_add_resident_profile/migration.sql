-- The address and consent a resident gives after joining an office's civic
-- panel, plus the civics id a later match will mint for them.
--
-- `user.resident_person_id` is deliberately separate from `user.person_id`:
-- the latter is the election-api gp_candidate_id for the candidate or
-- officeholder the account IS, set only by the data team's reverse-ETL. A
-- resident is somebody else's person, and the same account can be both, so a
-- match must never write the identity column the data team owns.
ALTER TABLE "user" ADD COLUMN "resident_person_id" TEXT;

CREATE TABLE "resident_profile" (
    "id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "user_id" INTEGER NOT NULL,
    "address_line1" TEXT NOT NULL,
    "address_line2" TEXT,
    "city" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "zip" TEXT NOT NULL,
    "google_place_id" TEXT,
    "consent_version" TEXT NOT NULL,
    "consent_accepted_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "resident_profile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "user_resident_person_id_key" ON "user"("resident_person_id");
CREATE UNIQUE INDEX "resident_profile_user_id_key" ON "resident_profile"("user_id");

ALTER TABLE "resident_profile" ADD CONSTRAINT "resident_profile_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
