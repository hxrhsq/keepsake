/** What the page says while it runs on a free-tier key. Null until the first count arrives. */
export function describeLocalAi(callsToday: number | null): string {
  const count = callsToday === null ? 'not known yet' : String(callsToday);
  return `Free tier: use invented content only. Calls used today: ${count}.`;
}
