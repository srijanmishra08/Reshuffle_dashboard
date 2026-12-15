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

/** To the company mailbox: a client sent a new request. */
export function requestNewForTeam(input: { companyName: string; title: string; type: string; priority: string; summary: string | null; id: string }): {
  subject: string;
  body: string;
} {
  return {
    subject: `New client request (${input.priority.toLowerCase()}): ${input.title}`,
    body: [
      `${input.companyName} sent a new request.`,
      ``,
      `Type: ${input.type}`,
      `Priority: ${input.priority}`,
      ``,
      input.summary ?? "The message is waiting for triage.",
      ``,
      `Open it: ${appBaseUrl()}/requests?open=${input.id}`,
    ].join("\n"),
  };
}

/** To the client: the status of their request changed. */
export function requestUpdateForClient(input: { title: string; status: string; note: string | null }): { subject: string; body: string } {
  return {
    subject: `Update on your request: ${input.title}`,
    body: [
      `Hello,`,
      ``,
      `Your request "${input.title}" is now: ${input.status}.`,
      ...(input.note ? [``, input.note] : []),
      ``,
      `See every update and reply here: ${appBaseUrl()}/portal`,
      ``,
      `${signOff()}`,
    ].join("\n"),
  };
}
