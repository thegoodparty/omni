-- A saved door-knocking draft is the flow, not a walk: it has no turf until
-- the candidate presses Create outreach, and finishing it deletes the draft.
-- Every other nativeDoorKnocking envelope still points at exactly one turf.
-- NOT VALID then VALIDATE, so the check on existing rows takes no long lock.
ALTER TABLE "outreach" ADD CONSTRAINT "outreach_native_door_knocking_turf_or_draft_check"
    CHECK (
        "outreach_type" <> 'nativeDoorKnocking'::"OutreachType"
        OR "door_knocking_turf_id" IS NOT NULL
        OR "status" = 'draft'::"OutreachStatus"
    ) NOT VALID;

ALTER TABLE "outreach" VALIDATE CONSTRAINT "outreach_native_door_knocking_turf_or_draft_check";

ALTER TABLE "outreach" DROP CONSTRAINT "outreach_native_door_knocking_turf_check";
