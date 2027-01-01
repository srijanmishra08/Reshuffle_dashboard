type Input = { contactName?: string | null; title: string; sender?: string | null };

const greeting = (name?: string | null) => `Hello${name ? ` ${name}` : ""},`;

/** The starting text of a follow-up email. The salesperson edits it before it is sent or scheduled. */
export function followUpEmail({ contactName, title, sender }: Input): { subject: string; body: string } {
  return {
    subject: `Following up: ${title}`,
    body: [greeting(contactName), "", `I wanted to follow up on ${title}.`, "Is there a good time to talk?", "", "Thanks", sender ?? ""].join("\n").trim(),
  };
}

export function followUpWhatsApp({ contactName, title, sender }: Input): string {
  return `${greeting(contactName)} ${sender ? `this is ${sender}. ` : ""}I wanted to follow up on ${title}. Is there a good time to talk?`;
}
