/** Layout queries: phone/motion preferences read once, then tracked. */
import { useEffect, useState } from "react";

export const PHONE_QUERY = "(max-width: 640px)";

function matches(query: string): boolean {
  return typeof window !== "undefined" && window.matchMedia(query).matches;
}

/** True below the phone breakpoint; rotation and resize update it live. */
export function useIsPhone(): boolean {
  const [phone, setPhone] = useState(() => matches(PHONE_QUERY));
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const onChange = (event: MediaQueryListEvent) => setPhone(event.matches);
    setPhone(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return phone;
}

export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => matches("(prefers-reduced-motion: reduce)"));
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}
