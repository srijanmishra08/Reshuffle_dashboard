"use client";

import { useState } from "react";

type Credential = { name: string; email: string; password: string };

export function DepartmentLogins() {
  const [rows, setRows] = useState<Credential[]>([]);
  const [status, setStatus] = useState("");
  async function issue() {
    setStatus("Creating…");
    try {
      const response = await fetch("/api/hq/logins", { method: "POST", headers: { "X-HQ-Action": "issue-missing" } });
      if (!response.ok) throw new Error();
      const { credentials } = await response.json();
      setRows(credentials);
      setStatus(credentials.length ? "Save these credentials now. Closing this list or refreshing clears the passwords." : "All six logins already exist.");
    } catch { setStatus("Could not confirm creation. Check Manage logins before retrying."); }
  }
  return <details className="mb-5 rounded-xl border bg-white p-4 text-sm">
    <summary className="cursor-pointer font-semibold">Department passwords</summary>
    <p className="my-3">One read-only HQ login per department. These usernames cannot receive email. Revoke a lost login in Manage logins, then issue a replacement here.</p>
    {!rows.length && <button className="rounded-lg bg-slate-900 px-4 py-2 text-white" disabled={status === "Creating…"} onClick={issue}>Create missing department logins</button>}
    <p role="status" className="my-2">{status}</p>
    {rows.map(row => <div className="border-t py-3" key={row.email}>
      <strong>{row.name}</strong>
      <code className="block break-all select-all">{row.email}</code>
      <code className="block break-all select-all">{row.password}</code>
    </div>)}
    {rows.length > 0 && <button className="rounded-lg border p-2" onClick={() => { setRows([]); setStatus(""); }}>Clear credentials from screen</button>}
  </details>;
}
