-- AlterEnum
-- A resident joins an office's civic panel through POST /v1/join. The role is
-- additive and grants nothing on its own: the org guards keep denying anything
-- below manager, and @AllowVolunteer() keeps excluding it.
ALTER TYPE "OrganizationRole" ADD VALUE 'resident';
