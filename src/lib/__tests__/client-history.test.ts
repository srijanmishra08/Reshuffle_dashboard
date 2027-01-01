import { describe, expect, it } from "vitest";
import { accountKey, groupHistory, historyFrom } from "../client-history";

const sample = {title:"Example · Brief", source:"client history", summary:"Scope", department:"marketing",
  sourceUrl:null, kind:"DOCUMENT", visibility:"DEPARTMENT", evidence:"REPORTED"};
describe("Client history",()=>{
  it("keeps departmental notes scoped and handles an empty server response",()=>{
    expect(historyFrom([], "marketing")).toEqual([]);
    expect(historyFrom([sample],"sales")).toEqual([]);
    expect(historyFrom([sample],"marketing")[0].client).toBe("Example");
  });
  it("only reuses shared portfolio references across teams",()=>{
    const row = {...sample,source:"reshxffle.com",department:"delivery",visibility:"COMPANY"};
    expect(historyFrom([row],"sales")).toHaveLength(1);
    expect(historyFrom([{...row,visibility:"OWNER_ONLY"}],"sales")).toHaveLength(0);
    expect(historyFrom([row],"finance")).toHaveLength(0);
  });
  it("groups spelling variants without conflating subsidiaries or partial matches",()=>{
    expect(accountKey("Payal fertiliser")).toBe(accountKey("Payal Fertilizers"));
    expect(accountKey("Spherecho Productions Pvt Ltd")).toBe(accountKey("Spherecho"));
    expect(accountKey("Voice of Artist")).not.toBe(accountKey("Spherecho"));
    expect(accountKey("Example")).not.toBe(accountKey("Example Studio"));
    expect(groupHistory(historyFrom([sample],"marketing"),"scope")).toHaveLength(1);
  });
});
