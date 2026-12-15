# Unfold JSON tests

Use Node.js 24 and the repository's existing development dependencies. The browser
suite expects Playwright's Chromium to be installed in the local browser cache.
Tests use a loopback fixture server and require no internet access.

| Command | What it runs |
| --- | --- |
| `npm run test:unit` | Native Node tests for the core modules and the free/Pro registry seam |
| `npm run test:e2e` | Builds `dist-test/` and runs the Chromium tests serially. The manifest test also builds production `dist/`. |
| `npm test` | Runs the unit suite, then the browser suite if the unit suite passes |

The browser tests use temporary Chromium profiles. The large-document test
generates `.tmp/large.json` locally and prints parse, render, ready, bulk toggle,
and scroll timings. The network test checks both browser requests and the
loopback server's request log.

Until the implementation lands, unit tests fail on imports from `src/` and
the browser suite's build step requires `scripts/build.mjs`.
