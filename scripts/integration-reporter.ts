import type { Reporter, TestModule } from 'vitest/node';

/** Required checks against a real service or client must never pass empty or with skipped tests. */
export default class IntegrationReporter implements Reporter {
  onTestRunEnd(modules: ReadonlyArray<TestModule>): void {
    const tests = modules.flatMap((module) => [...module.children.allTests()]);
    if (tests.length === 0 || tests.some((test) => test.result().state === 'skipped')) {
      process.exitCode = 1;
      console.error('Required AutoMem suite must execute tests without skips');
    }
  }
}
