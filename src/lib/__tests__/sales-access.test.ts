import { describe, expect, it } from "vitest";
import { salesMenu } from "../navigation";
import { salesAllowedPath } from "../sales-access";
import { whatsappLink, whatsappNumber } from "../whatsapp";

describe("sales login pages", () => {
  it("has exactly the four sections in its menu, all of them open to it", () => {
    expect(salesMenu.map((i) => i.title)).toEqual(["Record sales", "Stage board", "Module library", "Follow-ups"]);
    expect(salesMenu.every((i) => salesAllowedPath(i.href))).toBe(true);
  });

  it("opens one lead but nothing else", () => {
    expect(salesAllowedPath("/sales/abc123")).toBe(true);
    for (const path of ["/", "/d/sales", "/crm", "/crm/abc", "/finance", "/people", "/settings", "/access", "/sales/nodes", "/sales/abc/scopes/def", "/follow-ups/x", "/salesx"]) {
      expect(salesAllowedPath(path), path).toBe(false);
    }
  });
});

describe("WhatsApp links", () => {
  it("treats a bare 10-digit number as Indian and keeps an international one", () => {
    expect(whatsappNumber("98765 43210")).toBe("919876543210");
    expect(whatsappNumber("098765-43210")).toBe("919876543210");
    expect(whatsappNumber("+91 98765 43210")).toBe("919876543210");
    expect(whatsappNumber("+1 (415) 555-0100")).toBe("14155550100");
    expect(whatsappNumber("0044 20 7946 0958")).toBe("442079460958");
  });

  it("gives nothing for a number it cannot use", () => {
    for (const value of [null, undefined, "", "12345", "call me", "1234567890123456"]) expect(whatsappNumber(value)).toBeNull();
    expect(whatsappLink("12345", "Hi")).toBeNull();
  });

  it("puts the message in the link", () => {
    expect(whatsappLink("9876543210", "Hello & welcome?")).toBe("https://wa.me/919876543210?text=Hello%20%26%20welcome%3F");
  });
});
