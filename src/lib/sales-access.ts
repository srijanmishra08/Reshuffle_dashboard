/**
 * The pages a salesperson (role SALES) may open: record a sale, the stage board, one of their leads, the module library
 * and follow-ups. This only decides what is shown. The API refuses everything else on its own.
 */
const pages = new Set(["/sales", "/outreach", "/follow-ups", "/settings/modules"]);

export function salesAllowedPath(pathname: string): boolean {
  if (pages.has(pathname)) return true;
  return /^\/sales\/[^/]+$/.test(pathname) && pathname !== "/sales/nodes";
}
