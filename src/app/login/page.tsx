"use client";

import Link from "next/link";
import { useState } from "react";
import { authClient } from "@/lib/auth-client";
import { safeNextPath } from "@/lib/safe-next";

export default function LoginPage() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function signIn() {
    setBusy(true);
    setError(null);

    const callbackURL = safeNextPath(new URLSearchParams(window.location.search).get("next"));

    const result = await authClient.signIn.social({ provider: "google", callbackURL });

    if (result.error) {
      setError(result.error.message ?? "Could not sign in");
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-8 shadow-sm">
        <h1 className="text-xl font-semibold text-slate-900">ReShuffle OS</h1>
        <p className="mt-1 text-sm text-slate-500">Sign in with your Google account. Team members, clients, partner agencies and freelancers all use this page.</p>
        <button
          type="button"
          onClick={() => void signIn()}
          disabled={busy}
          className="mt-6 w-full rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {busy ? "Redirecting..." : "Continue with Google"}
        </button>
        <form className="mt-6 space-y-3 border-t border-slate-200 pt-5" onSubmit={async event => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          setBusy(true);
          setError(null);
          try {
            const result = await authClient.signIn.email({
              email: String(form.get("email")).trim().toLowerCase(),
              password: String(form.get("password")), rememberMe: false,
            });
            if (!result.error) { window.location.assign("/hq"); return; }
            setError("Check the department username and password.");
          } catch { setError("Could not connect. Try again."); }
          setBusy(false);
        }}>
          <h2 className="font-semibold">Department sign-in</h2>
          <input className="w-full rounded-lg border p-3" name="email" type="email" aria-label="Department username" placeholder="Department username" required autoComplete="username" />
          <input className="w-full rounded-lg border p-3" name="password" type="password" aria-label="Password" placeholder="Password" required autoComplete="current-password" />
          <button disabled={busy} className="w-full rounded-lg border p-3 font-medium">Open Company HQ</button>
        </form>
        {error ? <p className="mt-3 text-sm text-red-600">{error}</p> : null}
        <p className="mt-4 text-xs text-slate-400">Access is limited to emails we have approved. If yours does not work, ask your Reshuffle contact.</p>
        <p className="mt-2 text-xs text-slate-400"><Link href="/privacy" className="underline">Privacy policy</Link></p>
      </div>
    </main>
  );
}
