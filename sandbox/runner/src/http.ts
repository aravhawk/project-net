export type RetryOptions = {
  fetch?: typeof fetch;
  attempts?: number;
  delayMs?: number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * A fetch that tries again on a network error, a 429 or a 5xx, with a doubling delay. A 4xx comes back to the caller on
 * the first try, since asking again will not change the answer. After the last attempt the last response (or error) is returned.
 */
export async function retryFetch(url: string, init: RequestInit, options: RetryOptions = {}): Promise<Response> {
  const doFetch = options.fetch ?? fetch;
  const attempts = options.attempts ?? 4;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let delay = options.delayMs ?? 400;
  let last: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await doFetch(url, init);
      if (res.status !== 429 && res.status < 500) return res;
      last = res;
      if (attempt === attempts) return res;
      await res.arrayBuffer().catch(() => undefined);
    } catch (err) {
      last = err;
      if (attempt === attempts) throw err;
    }
    await sleep(delay);
    delay *= 2;
  }
  throw last instanceof Error ? last : new Error("The request failed.");
}
