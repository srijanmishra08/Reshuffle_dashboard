/**
 * Click-to-chat: a wa.me link that opens WhatsApp with the message typed in. The person still presses send.
 * Automatic sending needs the WhatsApp Business Cloud API, which is not built.
 */

/** Digits for wa.me, or null when the number cannot be used. A bare 10-digit number is taken as Indian. */
export function whatsappNumber(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const international = raw.trim().startsWith("+") || raw.trim().startsWith("00");
  let digits = raw.replace(/\D/g, "").replace(/^00/, "");
  if (!international) {
    digits = digits.replace(/^0+/, "");
    if (digits.length === 10) digits = `91${digits}`;
  }
  return digits.length >= 11 && digits.length <= 15 ? digits : null;
}

export function whatsappLink(raw: string | null | undefined, message: string): string | null {
  const number = whatsappNumber(raw);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}
