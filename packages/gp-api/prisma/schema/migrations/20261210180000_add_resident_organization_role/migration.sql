-- AlterEnum
-- A resident joins an office's civic panel through POST /v1/join. The role is
-- additive and grants nothing on its own: the org guards keep denying anything
-- below manager, @AllowVolunteer() keeps excluding it, and it is ranked last in
-- the org list so it can never become an account's default organization.
ALTER TYPE "OrganizationRole" ADD VALUE 'resident';
