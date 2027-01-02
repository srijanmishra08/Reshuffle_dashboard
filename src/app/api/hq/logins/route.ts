import { randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { departmentKeys, departmentLabels } from "@/lib/hq-types";
import { requireRole } from "@/server/authz";
import { ADMIN_ONLY } from "@/server/roles";
import { schema, getDb } from "@/server/db/client";
import { logActivity } from "@/server/services/activity";

export async function POST(request: Request) {
  const guard = await requireRole(ADMIN_ONLY);
  if (!guard.ok) return guard.response;
  if (guard.user.previewing || guard.user.previewReadOnly ||
      request.headers.get("origin") !== new URL(request.url).origin ||
      request.headers.get("x-hq-action") !== "issue-missing") {
    return new Response(null, { status: 403 });
  }
  const { orgId, id: actorId } = guard.user;
  const db = getDb();
  const suffix = "@hq.reshuffle.invalid";
  const credentials = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"hq-logins:" + orgId}))`);
    const [actor] = await tx.select().from(schema.user).where(eq(schema.user.id, actorId)).for("update");
    if (!actor || actor.orgId !== orgId || !actor.active) throw new Error("Invalid administrator");
    const existing = await tx.select().from(schema.allowedEmails).where(and(
      eq(schema.allowedEmails.orgId, orgId), like(schema.allowedEmails.email, "%" + suffix)
    ));
    const issued = [];
    for (const department of departmentKeys) {
      if (existing.some(row => row.department === department)) continue;
      // Revocation followed by reissue never reactivates the previous identity.
      const email = department + "-" + randomBytes(5).toString("hex") + suffix;
      const password = randomBytes(24).toString("base64url");
      const id = randomUUID();
      const now = new Date();
      const name = departmentLabels[department];
      await tx.insert(schema.allowedEmails).values({ email, orgId, role: "DEPARTMENT", department, createdBy: actorId });
      await tx.insert(schema.user).values({ id, name, email, orgId, role: "DEPARTMENT", createdAt: now, updatedAt: now });
      await tx.insert(schema.account).values({
        id: randomUUID(), userId: id, accountId: id, providerId: "credential",
        password: await hashPassword(password), createdAt: now, updatedAt: now,
      });
      await logActivity({ actorId, module: "settings", action: "access.issue", entityType: "access", entityId: id, metadata: { department } }, tx);
      issued.push({ name, email, password });
    }
    return issued;
  });
  return Response.json({ credentials }, { headers: { "Cache-Control": "private, no-store" } });
}
