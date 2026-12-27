import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const directory = '.github/workflows';

describe('GitHub Actions', () => {
  it('pins every external action to a commit, with its version in a comment', () => {
    const external = readdirSync(directory).flatMap((file) => {
      const text = readFileSync(`${directory}/${file}`, 'utf8');
      const jobs: { uses?: string; steps?: { uses?: string }[] }[] = Object.values(
        parse(text).jobs
      );
      return jobs
        .flatMap((job) => [job.uses, ...(job.steps ?? []).map((step) => step.uses)])
        .filter((uses): uses is string => uses !== undefined && !uses.startsWith('./'))
        .map((uses) => ({ file, uses, text }));
    });

    expect(external.length).toBeGreaterThan(0);
    expect(
      external
        .filter(
          ({ uses, text }) =>
            !/@[0-9a-f]{40}$/.test(uses) ||
            !/^ # v\d+\.\d+\.\d+\n/.test(text.slice(text.indexOf(uses) + uses.length))
        )
        .map(({ file, uses }) => `${file}: ${uses}`)
    ).toEqual([]);
  });

  it('auto-merges only npm updates', () => {
    const { steps } = parse(readFileSync(`${directory}/dependabot-auto-merge.yml`, 'utf8')).jobs[
      'auto-merge'
    ];
    const condition = (run: string) =>
      steps.find((step: { run?: string }) => step.run?.includes(run)).if.replace(/\s+/g, ' ');
    const arm = condition('gh pr merge --auto');

    expect(arm).toContain("steps.metadata.outputs.package-ecosystem == 'npm_and_yarn'");
    // The cancel step must cover exactly what the arm step refuses.
    expect(condition('gh pr merge --disable-auto')).toBe(`!cancelled() && !(${arm})`);
  });
});
