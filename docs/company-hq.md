# Company HQ (source catalogue and scoped sign-ins)

The Company HQ link on the existing staff dashboard opens `/hq`. This is a source
catalogue beside existing CRM, Delivery, Finance and Knowledge modules. It does not
copy attachments, broaden source permissions, automatically mark live CRM projects
completed or replace existing routes. It tracks verified or reported project history,
software and knowledge references without treating a marketing claim as acceptance.

## Roles and permissions

Existing roles retain their existing permissions. A founder/admin can use Access →
Give someone access, select **Department workspace**, choose one of the six actual
departments (Sales, CRM, Finance, Marketing, Delivery, People & Admin), and enter
the individual's verified Google account. There is no shared departmental password.
The user signs in at the existing login page and is redirected to HQ, not the legacy
staff dashboard. On every request the server reloads the allowlist and department.
Removing access or changing the department takes effect on the next request.

- ADMIN: sees all HQ records in the session organization, can preview and import.
- MANAGER/MEMBER: see only COMPANY records in HQ; their existing screens are unchanged.
- DEPARTMENT: sees COMPANY and its assigned DEPARTMENT records, never OWNER_ONLY
  records or other departments' records. This role is intentionally not in STAFF
  or MANAGERS: legacy operations APIs are not necessarily scoped to departments.
- SALES, CLIENT, AGENCY, FREELANCER: cannot access HQ.

**Department sign-ins are read-only HQ sign-ins.** Do not assign existing staff this
role without discussing the impact on their current operational work. A future
department-operational write role must first apply row-level authorization to each
legacy API and its indirect data reads; merely hiding navigation is not authorization.

## Import

Obtain the company's reviewed private inventory outside Git. Use the admin HQ import
panel to select a JSON file or paste JSON. It supports a dry run then a commit of
the exact previewed payload. API: `POST /api/hq/import` (authenticated admin),
`GET /api/hq` (authorized scoped list). Source documents, credentials, notes and real
data must not be committed to source control.

A synthetic example:

```json
{
  "dryRun": true,
  "records": [
    {
      "externalId": "example-001",
      "source": "manual",
      "kind": "DOCUMENT",
      "title": "Example reference",
      "summary": "Synthetic metadata only",
      "sourceUrl": "https://example.test/reference",
      "department": "delivery",
      "visibility": "OWNER_ONLY",
      "evidence": "UNKNOWN"
    }
  ]
}
```

Allowed kinds: DOCUMENT, PROJECT, SOFTWARE. Evidence: VERIFIED (checked at source;
not necessarily delivered), REPORTED, PROPOSAL, PENDING_ACCESS, UNKNOWN.
Visibility defaults OWNER_ONLY. DEPARTMENT requires one valid department, set only
after the source audience has been verified. COMPANY is for information expressly
safe for company-wide display; finance, people/admin and CRM/client records cannot
be company-shared. Keep actual sensitive financial/legal/client material owner-only
unless specific authorization and source permissions are established. Source URLs
must be HTTPS without embedded credential-like parameters, and source URL access
is controlled by the original provider. Do not import capability-sharing URLs that
permit unauthorized access, secrets, passwords, or private personal information.

A record is uniquely keyed by organization, source (trimmed lowercase), externalId.
Use stable provider IDs, not an ordinal that may change. An unchanged re-import is a
no-op; changes to an existing record cause conflict, never silent replacement or ACL
broadening. Any conflict on commit aborts that batch. The import is limited to 1,000
records and 4 MB per request; split larger imports. Treat the import preview as a
reconciliation check and do not disable it. Newly inserted records are counted in
the activity log, not the sensitive record content. No import sends any message or
contacts the underlying providers.

## Review existing record access

In the admin HQ catalogue, expand Review / change access on an individual record.
Select the exact scope and confirm the source audience was reviewed. The server
checks that the session is a real admin in the same organization, validates the
visibility and department, and logs old/new access. The record ID, content and
provenance do not change. An unchanged request is a no-op. Reimports still reject
changed classification rather than overwrite this explicit decision.

## Deployment verification

Migration `0032_hq_registry.sql` adds one RLS-enabled catalogue table and a nullable
scope field to the existing allowlist. Apply to development/staging or a backed-up
database through the existing migration runner before rolling out the code. Test
with synthetic records and an approved test Google account. Confirm department
login redirects to HQ, and direct calls to staff finance, clients, documents, and
delivery APIs return 403. Compare owner, finance and delivery lists. Do not commit
real credentials or production exports. The existing production deployment path
automatically applies migrations; review and test before merging to main.
