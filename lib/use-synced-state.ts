import { useState } from "react";

/**
 * Local state that starts from a server value and follows it when it changes.
 *
 * Used for one tap toggles (signal, save, follow, join). `useOptimistic` snaps back to the server value as soon as
 * the action settles, which is wrong when the action does not re-render the page that supplied the value: the
 * button would show the old state although the change was saved. Here the new value stays until the server
 * hands down a different one, and a failed action sets the previous value back explicitly.
 */
export function useSyncedState<T>(server: T): readonly [T, (next: T) => void] {
  const [value, setValue] = useState(server);
  const [seen, setSeen] = useState(server);
  if (!Object.is(seen, server)) {
    setSeen(server);
    setValue(server);
  }
  return [value, setValue] as const;
}
