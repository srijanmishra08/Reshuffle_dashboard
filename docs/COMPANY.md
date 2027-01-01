# Company directory

The Company tab at /company shows the workflow and published portfolio for internal users. Links to Docs and Projects open existing operational modules. The portfolio is a January 1, 2027 snapshot of reshxffle.com. It includes separate FOMO builds and separates the Spherecho website from the film campaign. It does not establish acceptance, payment, or a completion date.

The restricted index is company-private.json in the project root. Keep this file out of Git and public assets. It holds source links and descriptions, not private document bodies or credentials. Source permissions still apply. The index excludes ambiguous personal projects and sample CRM contacts. Search labels reflect the source at collection time. No automatic refresh runs.

## Install using Node 24 from the repository root

1. Run `node scripts/company-check.mjs` to test the local index and access policy.
2. Run `node scripts/company-import.mjs` to validate without writing.
3. With the existing dashboard environment configured, run `node --env-file=.env scripts/company-import.mjs --apply`. The transaction creates the private company_internal schema and replaces only the default organisation's directory snapshot. Re-importing preserves assignments. The runtime database role must have access to these private tables. Before installation, default organisation admins can view the local index if present.
4. Release the application through the dashboard's normal deployment process. Under Company, an admin can assign one department per existing allowlisted manager or member. Save a blank selection to revoke. No staff accounts are created by this import.
5. Sign in as a member and verify only shared work and that department appear. Verify a manager with Finance sees Finance and no Leadership links. Check that a freelancer gets no directory. Existing module permissions are independent.

The workflow is a proposed operating sequence based on the dashboard modules. Teams may work in parallel. Confirm assignments with the account owner before granting access.
