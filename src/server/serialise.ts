/**
 * Run async work one item at a time, in call order.
 *
 * For directory browses: cerebellum keeps one directory cursor per REMOTE, and
 * two concurrent browses both get HTTP 500. Browser retries, a second tab or a
 * second user on the same pairing all produce concurrency, and the bridge is
 * the one place every request passes through.
 */
export function serialiser() {
  let queue: Promise<unknown> = Promise.resolve();
  return function run<T>(work: () => Promise<T>): Promise<T> {
    // Both arms are `work`: a rejected predecessor must not stop the next
    // caller, and must not leave the chain permanently rejected either.
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
}
