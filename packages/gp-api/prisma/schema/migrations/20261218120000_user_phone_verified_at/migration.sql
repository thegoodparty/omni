-- When Clerk verified this account's phone number.
--
-- The sign-up phone step writes a typed number to `user.phone` with no proof
-- it belongs to the person. Only the server-side Clerk read in
-- ResidentJoinService sets this stamp, so a later step can tell a verified
-- number apart from one a resident typed. Additive and nullable: the old
-- release serving during the drain never reads it.
ALTER TABLE "user" ADD COLUMN "phone_verified_at" TIMESTAMP(3);
