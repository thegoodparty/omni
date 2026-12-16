-- A resident who signs themselves up for an office's civic panel is on the
-- panel: they consented, and the seat is a CivicPanelMembership. The contact
-- record, its civic_panel filter and the panel readers all read the layered
-- contact status instead, which the sign-up path never wrote.
--
-- `resident_signup` joins ContactStatusSource so the resident's own answer
-- reads as a join the resident made, not as a hand edit by an official.
--
-- Additive only: `ALTER TYPE ... ADD VALUE`.
ALTER TYPE "ContactStatusSource" ADD VALUE 'resident_signup';
