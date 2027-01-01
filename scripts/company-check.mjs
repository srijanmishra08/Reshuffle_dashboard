import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { validateDirectory, visibleResources, departments } from "../src/server/company-policy.ts";

const data = JSON.parse(readFileSync("company-private.json", "utf8"));
const rows = validateDirectory(data);
const projects = JSON.parse(readFileSync("src/app/company/portfolio.json", "utf8"));
assert.equal(projects.filter(row => row.caseStudy).length, 8);
assert.equal(new Set(projects.map(row => row.title)).size, projects.length);
assert.throws(() => validateDirectory([data[0], data[0]]));
assert.throws(() => validateDirectory([{ ...data[0], url: "javascript:alert(1)" }]));
assert.deepEqual(visibleResources(rows, "ADMIN", ""), rows);
for (const department of departments) {
  const scoped = visibleResources(rows, "MANAGER", department);
  assert(scoped.length && scoped.every(r => r.department === department && r.source !== "Library"));
  assert.equal(visibleResources(rows, "FREELANCER", department).length, 0);
  assert.equal(visibleResources(rows, "MEMBER", department).length, department === "Finance" ? 0 : scoped.length);
}
for (const department of ["", "Leadership", "Other"]) assert.equal(visibleResources(rows, "MANAGER", department).length, 0);
console.log("Directory checks passed", rows.length, projects.length);
