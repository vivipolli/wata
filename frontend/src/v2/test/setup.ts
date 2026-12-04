/* Test setup for the v2 layer: DOM matchers and cleanup between tests. */
import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// findBy*/waitFor give up after 1 s by default; 5 s is headroom for a loaded machine (several suites or builds at
// once), not a fix for any test: a missing element still fails. Races (a test reading before its data arrives) are
// caught by `npm run test:atraso`, which delays every mocked promise; DetalheAcordo, whose intermittent failure led
// to this ceiling, passes there in every mode, so that failure was not a race.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => cleanup());

// jsdom does not implement scrolling; the shell scrolls to the top on route change.
window.scrollTo = () => {};

// jsdom has no ResizeObserver; browsers do. A no-op keeps size-aware charts renderable in tests.
if (!('ResizeObserver' in window)) {
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
