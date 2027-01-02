/**
 * Tells asynchronous work whether the object it was started for is still open.
 *
 * `begin` is called on every switch to another object and ends all earlier sessions.
 * Both methods return a check to call before each write that follows an await.
 */
export function createSessionGuard(): {
  begin: () => () => boolean;
  current: () => () => boolean;
} {
  let latest = 0;
  const checkFor = (session: number) => () => session === latest;
  return {
    begin: () => checkFor(++latest),
    current: () => checkFor(latest),
  };
}
