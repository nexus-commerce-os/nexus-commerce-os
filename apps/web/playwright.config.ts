/**
 * Real browsers at the exact widths that were only ever asserted from source.
 *
 * WHY THIS EXISTS. Every responsive claim about this site so far came from
 * reading CSS or from a preview pane that cannot emulate below about 412px.
 * That is not measurement. `script-src 'self'` blocked Next's inline bootstrap
 * and React never hydrated on the live site for as long as the policy had been
 * in place, and no check noticed, because every check inspected the artifact
 * rather than running it. An HTTP 200 is not evidence that a page works.
 *
 * WHY `wrangler dev` AND NOT A STATIC SERVER. A static server over `out/` would
 * serve the HTML without the Worker, and the Worker is what mints the CSP
 * nonce, rewrites the policy and handles the waitlist. Testing the assets alone
 * would pass while the thing that broke hydration in production went
 * unexercised. `wrangler dev` runs the real Worker in front of the real assets.
 *
 * The `[build]` hook in wrangler.toml runs on `dev` too, but WRANGLER_COMMAND
 * is then "dev", so the provenance gate reports "not a deploy" and steps aside.
 * The legal release gate still runs, which is correct.
 *
 * 320 is the narrowest width worth supporting (iPhone SE / small Android);
 * 1920 is a desktop monitor. 412 is the common Android logical width and is
 * included because it is the point the in-app preview pane could not go below,
 * so it is the width whose claims were least verified.
 */
import { defineConfig, devices } from '@playwright/test';

/** The widths the founder asked for, exactly. */
const WIDTHS = [320, 375, 390, 412, 768, 1024, 1440, 1920] as const;

/** Tall enough that full-page screenshots are meaningful, short enough to scroll. */
const heightFor = (width: number) => (width < 768 ? 844 : width < 1440 ? 900 : 1080);

const PORT = Number(process.env.PW_PORT ?? 8788);

export default defineConfig({
  testDir: './e2e',
  // A failing responsive assertion is almost never a race; retrying hides a
  // real layout bug behind a second attempt. One retry in CI only, for genuine
  // infrastructure flakes.
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  // Deterministic ordering matters more than speed here: the screenshots are
  // the deliverable and they should come out in a stable order.
  workers: process.env.CI ? 2 : undefined,
  // Within a file, tests run in declaration order in one worker unless a file
  // opts out. waitlist.spec.ts relies on that ordering for the rate-limit test.
  fullyParallel: false,
  reporter: process.env.CI
    ? [
        ['list'],
        ['html', { outputFolder: 'playwright-report', open: 'never' }],
        // JSON too, because `verify-browser-coverage.mjs` reads it to prove the
        // suite actually ran what it claims. A green run of nothing looks
        // identical to a green run of everything without it.
        ['json', { outputFile: 'playwright-report/report.json' }],
      ]
    : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    // Screenshots and traces only for failures, except where a test asks for
    // one explicitly as evidence.
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    // One project per width, so a failure names the width it failed at. These
    // cover LAYOUT and rendering only; they deliberately submit nothing.
    ...WIDTHS.map((width) => ({
      name: `w${width}`,
      testMatch: /responsive\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width, height: heightFor(width) },
        // Below the tablet breakpoint, behave like a touch device: layout that
        // only works with a mouse is a bug at 320px.
        hasTouch: width < 768,
        isMobile: false,
      },
    })),
    /*
     * THE CATALOGUE SUITE RUNS ONCE, not at all eight widths.
     *
     * It was running NOWHERE — `testMatch` listed only responsive.spec.ts, so
     * every test in catalog.spec.ts was collected by no project and never
     * executed, which in the summary is indistinguishable from passing. The
     * first repair put it in all eight width projects, and that broke
     * something else: two parallel workers each driving eight projects' worth
     * of catalogue requests through ONE `wrangler dev` killed the dev server
     * partway through three consecutive CI runs — an empty `✘ [ERROR]`, then
     * every remaining test failing with ECONNREFUSED. Measured: it died after
     * 63, 81 and 83 tests on three separate runs, at a different width each
     * time.
     *
     * Running it eight times was never the point. These are assertions about
     * WHAT /products says — published, empty, unavailable — and the answer
     * does not depend on the viewport. The layout of those pages at every
     * width is covered by responsive.spec.ts, which still runs at all eight.
     *
     * So: once, at a middle width, which is a real width rather than a
     * nominal one.
     */
    {
      name: 'catalog',
      testMatch: /catalog\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1024, height: heightFor(1024) },
      },
    },
    /*
     * The waitlist flows run ONCE, serially, in a project of their own.
     *
     * WHY NOT AT EVERY WIDTH. The Worker rate-limits to 5 posts per 60s and,
     * under `wrangler dev`, every request shares one bucket because
     * CF-Connecting-IP is absent. Submitting from eight parallel projects
     * exhausted the budget and the last three widths failed while the rate
     * limiter was working correctly — a test that fights a protection teaches
     * you to remove the protection. Running the flows once, in a known order,
     * makes the budget predictable enough to assert the limit ON PURPOSE.
     *
     * The per-width suites still assert the form is REACHABLE at every width,
     * which is the part that is actually width-dependent.
     */
    {
      name: 'flows',
      testMatch: /waitlist\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 } },
    },
  ],
  webServer: {
    // `--local` keeps KV in a local simulation: no production namespace is
    // touched and no credential is needed.
    //
    // THE SEED RUNS FIRST, AND IT IS NOT OPTIONAL. Without it the local D1 has
    // no schema at all, every catalogue query fails with "no such table:
    // catalog_publication_pointer", and — before INC-0015 — a failed read fell
    // through to the exported static page and answered 200. This suite went
    // green for its whole life while screenshotting a two-product static
    // export instead of the catalogue it was written to check. Chaining it to
    // the server command is what makes that impossible to forget; it is
    // idempotent and skips when the schema is already complete.
    command: `node scripts/seed-local-d1.mjs && npx wrangler dev --port ${PORT} --ip 127.0.0.1 --local`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    // Startup compiles the catalogue first, which is most of this.
    timeout: 300_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
