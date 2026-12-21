import { describe, expect, it, vi } from "vitest";
import { detectLanguage, ruleTriage, triageMessage, type TriageProvider } from "../ticket-triage";

describe("detectLanguage", () => {
  it("tells English, Hindi and Hinglish apart", () => {
    expect(detectLanguage("The invoice page shows the wrong total")).toBe("ENGLISH");
    expect(detectLanguage("बिलिंग पेज पर भुगतान बटन काम नहीं कर रहा")).toBe("HINDI");
    expect(detectLanguage("billing page pe payment button kaam nahi kar raha hai")).toBe("HINGLISH");
    expect(detectLanguage("login पेज खराब है")).toBe("HINGLISH");
    expect(detectLanguage("12345 !!")).toBe("OTHER");
  });
});

describe("ruleTriage", () => {
  it("reads bugs in all three languages", () => {
    expect(ruleTriage("The app crashes when I open reports").kind).toBe("BUG");
    expect(ruleTriage("order page kaam nahi kar raha").kind).toBe("BUG");
    expect(ruleTriage("रिपोर्ट गलत दिख रही है").kind).toBe("BUG");
  });

  it("reads new features, changes, maintenance and questions", () => {
    expect(ruleTriage("Humein ek naya report chahiye for monthly sales").kind).toBe("NEW_FEATURE");
    expect(ruleTriage("Please change the button colour to green").kind).toBe("CHANGE");
    expect(ruleTriage("Domain renewal is due next week").kind).toBe("MAINTENANCE");
    expect(ruleTriage("How do I export customers?").kind).toBe("QUESTION");
  });

  it("sets priority from urgency words and the request", () => {
    expect(ruleTriage("Site is down, customers cannot pay, urgent").priority).toBe("URGENT");
    expect(ruleTriage("checkout broken, jaldi fix karo").priority).toBe("HIGH");
    expect(ruleTriage("Small change: rename the tab, koi jaldi nahi").priority).toBe("LOW");
    expect(ruleTriage("The app crashes on save").priority).toBe("NORMAL");
  });

  it("makes a short title from the first sentence", () => {
    const r = ruleTriage(`${"word ".repeat(40)}. Second sentence.`);
    expect(r.title.length).toBeLessThanOrEqual(80);
    expect(r.summary).toContain("Second sentence");
  });
});

describe("triageMessage", () => {
  const provider = (impl: TriageProvider["triage"]): TriageProvider => ({ model: "test-model", triage: vi.fn(impl) });

  it("uses the model's answer when it works", async () => {
    const p = provider(async () => ({ language: "HINGLISH", kind: "BUG", priority: "HIGH", title: "  Payment   button broken ", summary: "The payment button does nothing." }));
    const r = await triageMessage({ message: "payment button kaam nahi kar raha", clientName: "Fake Traders" }, p);
    expect(r).toMatchObject({ source: "AI", model: "test-model", kind: "BUG", priority: "HIGH", title: "Payment button broken" });
    expect(p.triage).toHaveBeenCalledWith({ message: "payment button kaam nahi kar raha", clientName: "Fake Traders" });
  });

  it("falls back to the keyword rules when the model fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const r = await triageMessage({ message: "The app crashes on save" }, provider(async () => Promise.reject(new Error("timeout"))));
    expect(r).toMatchObject({ source: "RULES", model: null, kind: "BUG" });
    warn.mockRestore();
  });

  it("uses the rules without a provider", async () => {
    expect((await triageMessage({ message: "Please add a new report" }, null)).source).toBe("RULES");
  });
});
