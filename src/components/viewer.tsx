"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect } from "react";
import { salesAllowedPath } from "@/lib/sales-access";

const ViewerContext = createContext({ salesOnly: false });

/** Whether the signed-in person has the restricted sales login. */
export const useViewer = () => useContext(ViewerContext);

/**
 * Wraps the team dashboard. For a salesperson it also sends any other page back to Record sales: a layout is not run
 * again on in-app navigation, so this has to live in the browser.
 */
export function ViewerProvider({ salesOnly, children }: { salesOnly: boolean; children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const blocked = salesOnly && !salesAllowedPath(pathname);

  useEffect(() => {
    if (blocked) router.replace("/sales");
  }, [blocked, router]);

  return <ViewerContext.Provider value={{ salesOnly }}>{blocked ? null : children}</ViewerContext.Provider>;
}

/** Hides what a salesperson cannot use. */
export function TeamOnly({ children }: { children: React.ReactNode }) {
  return useViewer().salesOnly ? null : children;
}
