const signOff = () => process.env.NEXT_PUBLIC_APP_NAME || "ReShuffle";

export function appBaseUrl(): string {
  return (process.env.BETTER_AUTH_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

export function portalInvite(input: { role: string }): { subject: string; body: string } {
  const portal = input.role === "CLIENT" ? "client portal" : input.role === "AGENCY" ? "partner portal" : input.role === "FREELANCER" ? "freelancer portal" : input.role === "SALES" ? "sales dashboard" : "dashboard";
  return {
    subject: `You have been invited to the ${signOff()} ${portal}`,
    body: [
      `Hello,`,
      ``,
      `You now have access to the ${signOff()} ${portal}.`,
      ``,
      `Sign in with this Google account here:`,
      `${appBaseUrl()}/login`,
      ``,
      `If you were not expecting this, you can ignore this email.`,
      ``,
      `${signOff()}`,
    ].join("\n"),
  };
}

export function scopeLink(input: { path: string; title?: string | null }): { subject: string; body: string } {
  return {
    subject: input.title ? `Scope of work: ${input.title}` : "Your scope of work",
    body: [
      `Hello,`,
      ``,
      `Please review and accept the scope of work${input.title ? ` for ${input.title}` : ""} here:`,
      `${appBaseUrl()}${input.path}`,
      ``,
      `The link stays open for 30 days. Reply to this email if you have any questions.`,
      ``,
      `${signOff()}`,
    ].join("\n"),
  };
}

export type DigestItem = { label: string; detail: string; when: string };

export function followUpDigest(input: { date: string; items: DigestItem[] }): { subject: string; body: string } {
  const lines = input.items.map((i) => `- ${i.label}: ${i.detail} (${i.when})`);
  return {
    subject: `Follow-ups due: ${input.items.length} on ${input.date}`,
    body: [`Follow-ups due today or overdue:`, ``, ...lines, ``, `Open your follow-ups: ${appBaseUrl()}/follow-ups`].join("\n"),
  };
}

/** To the client who sent a request, when the team resolves it. */
export function ticketResolved(input: { number: number; title: string; resolution: string }): { subject: string; body: string } {
  return {
    subject: `Resolved: request #${input.number} - ${input.title}`,
    body: [
      `Hello,`,
      ``,
      `Your request #${input.number} (${input.title}) has been resolved.`,
      ``,
      `What was done:`,
      input.resolution,
      ``,
      `See it, or tell us if something is still not right, in your portal:`,
      `${appBaseUrl()}/portal/support`,
      ``,
      `${signOff()}`,
    ].join("\n"),
  };
}

/** To the team member a client request was assigned to. */
export function ticketAssigned(input: { number: number; title: string; clientName: string; kind: string; priority: string; summary: string; ticketId: string }): {
  subject: string;
  body: string;
} {
  return {
    subject: `[${input.priority}] Client request #${input.number} assigned to you: ${input.title}`,
    body: [
      `${input.clientName} sent a ${input.kind.toLowerCase().replace("_", " ")} request and it is now yours.`,
      ``,
      input.summary,
      ``,
      `Open it here:`,
      `${appBaseUrl()}/support?open=${input.ticketId}`,
      ``,
      `${signOff()}`,
    ].join("\n"),
  };
}
