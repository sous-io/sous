// Preloaded into every sous a test starts (vitest.config.ts puts it in NODE_OPTIONS), so no test
// reaches the network: `fetch` to anything but this machine throws, as it does on a machine with
// no network. The repositories sous builds in (`sous`, `the-pantry`) are on GitHub and are always
// trusted, so a command that reads every trusted repository would otherwise reach out.
const local = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//i;
const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);

  if (local.test(url)) {
    return realFetch(input, init);
  }

  throw new Error(`offline: this test machine cannot reach ${url}`);
};
