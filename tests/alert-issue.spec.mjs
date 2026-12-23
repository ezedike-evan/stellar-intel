// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findOpenAlert, raiseAlert } from '../scripts/lib/alert-issue.mjs';

// #2362: alert titles used to carry the date and workflows matched them
// exactly, so a problem lasting N days opened N issues.

const KIND = '[nightly] integrity failure';

function issue(number, title, extra = {}) {
  return { number, title, state: 'open', ...extra };
}

describe('findOpenAlert', () => {
  it('finds an older open issue, including one with a dated title', () => {
    const older = issue(10, `${KIND} — 2026-11-01`);
    expect(findOpenAlert([older], KIND)).toBe(older);
  });

  it('finds an open issue with the undated title', () => {
    const open = issue(11, KIND);
    expect(findOpenAlert([open], KIND)).toBe(open);
  });

  it('picks the oldest when several of the kind are open', () => {
    const issues = [issue(30, KIND), issue(12, `${KIND} — 2026-11-02`), issue(20, KIND)];
    expect(findOpenAlert(issues, KIND).number).toBe(12);
  });

  it('finds nothing when none is open', () => {
    expect(findOpenAlert([], KIND)).toBeUndefined();
  });

  it('ignores a different kind', () => {
    const issues = [
      issue(1, '[data-health] anchor degraded — 2026-11-01'),
      issue(2, `${KIND} again`),
      issue(3, `${KIND} — see notes`),
      issue(4, `Fix the ${KIND}`),
    ];
    expect(findOpenAlert(issues, KIND)).toBeUndefined();
  });

  it('treats each branch as its own e2e kind', () => {
    const issues = [
      issue(1, '[e2e] Playwright failed on dev — 2026-11-01'),
      issue(2, '[e2e] Playwright failed on main-hotfix'),
    ];
    expect(findOpenAlert(issues, '[e2e] Playwright failed on main')).toBeUndefined();
    expect(findOpenAlert(issues, '[e2e] Playwright failed on dev').number).toBe(1);
  });

  it('ignores a closed issue', () => {
    expect(findOpenAlert([issue(5, KIND, { state: 'closed' })], KIND)).toBeUndefined();
  });

  it('ignores a pull request, which the issues API also returns', () => {
    expect(findOpenAlert([issue(6, KIND, { pull_request: {} })], KIND)).toBeUndefined();
  });
});

describe('raiseAlert', () => {
  function harness(issues) {
    const listForRepo = () => {};
    const createComment = vi.fn(async () => ({}));
    const create = vi.fn(async () => ({ data: { number: 99 } }));
    // `paginate` returns every page; a single listForRepo call would not.
    const paginate = vi.fn(async () => issues);
    return {
      github: { paginate, rest: { issues: { listForRepo, createComment, create } } },
      context: { repo: { owner: 'o', repo: 'r' } },
      core: { info: vi.fn() },
      listForRepo,
      paginate,
      createComment,
      create,
    };
  }

  const alert = { title: KIND, label: 'nightly-alert', extraLabels: ['bug'], body: 'it broke' };

  it('comments on the older open issue instead of opening another', async () => {
    const h = harness([issue(10, `${KIND} — 2026-11-01`)]);
    await raiseAlert({ ...h, ...alert });

    expect(h.createComment).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      issue_number: 10,
      body: 'it broke',
    });
    expect(h.create).not.toHaveBeenCalled();
  });

  it('searches every page of open issues under the label', async () => {
    const h = harness([]);
    await raiseAlert({ ...h, ...alert });

    expect(h.paginate).toHaveBeenCalledWith(h.listForRepo, {
      owner: 'o',
      repo: 'r',
      state: 'open',
      labels: 'nightly-alert',
      per_page: 100,
    });
  });

  it('opens an undated issue, carrying the searched label, when none is open', async () => {
    const h = harness([]);
    await raiseAlert({ ...h, ...alert });

    expect(h.create).toHaveBeenCalledWith({
      owner: 'o',
      repo: 'r',
      title: KIND,
      body: 'it broke',
      labels: ['nightly-alert', 'bug'],
    });
    expect(h.createComment).not.toHaveBeenCalled();
  });

  it('opens a new issue when only a different kind is open', async () => {
    const h = harness([issue(1, '[live-anchor] degradation detected')]);
    await raiseAlert({ ...h, ...alert });

    expect(h.create).toHaveBeenCalledOnce();
    expect(h.createComment).not.toHaveBeenCalled();
  });

  it('opens a new issue once the earlier one is closed', async () => {
    const h = harness([issue(10, KIND, { state: 'closed' })]);
    await raiseAlert({ ...h, ...alert });

    expect(h.create).toHaveBeenCalledOnce();
    expect(h.createComment).not.toHaveBeenCalled();
  });

  it('posts the shorter comment when one is given', async () => {
    const h = harness([issue(10, KIND)]);
    await raiseAlert({ ...h, ...alert, comment: 'again' });

    expect(h.createComment).toHaveBeenCalledWith(expect.objectContaining({ body: 'again' }));
  });
});

describe('the alerting workflows', () => {
  const dir = join(process.cwd(), '.github', 'workflows');
  const IMPORT = 'scripts/lib/alert-issue.mjs';

  /** Each job of every workflow that loads the shared module. */
  const callers = readdirSync(dir).flatMap((file) => {
    const text = readFileSync(join(dir, file), 'utf8');
    return text
      .split(/^ {2}(?=[A-Za-z0-9_-]+:\s*$)/m)
      .filter((job) => job.includes(IMPORT))
      .map((job) => ({ file, job }));
  });

  it('all go through the shared module', () => {
    expect(callers.map((c) => c.file).sort()).toEqual([
      'data-health.yml',
      'e2e.yml',
      'live-anchor-checks.yml',
      'nightly.yml',
      'reputation-cron.yml',
    ]);
    expect(existsSync(join(process.cwd(), IMPORT))).toBe(true);
  });

  // Without a checkout the import throws and no alert is ever raised.
  it.each(callers)('$file checks the repository out before loading it', ({ job }) => {
    const checkout = job.indexOf('uses: actions/checkout@');
    expect(checkout).toBeGreaterThan(-1);
    expect(checkout).toBeLessThan(job.indexOf(IMPORT));
    const sparse = job.match(/sparse-checkout:\s*(\S+)/);
    if (sparse) expect(sparse[1]).toBe('scripts/lib');
  });

  it.each(callers)('$file does not open or search issues by itself', ({ job }) => {
    expect(job).not.toMatch(/issues\.(create|createComment|listForRepo)\(/);
  });
});

// #2376: `live-anchor-vitest` continues on error, so GitHub reports its
// `result` as success whatever its tests did. These run the alert job's own
// `if:`, `env:` and script against the values GitHub hands it.
describe('the live-anchor alert', () => {
  const workflow = readFileSync(
    join(process.cwd(), '.github', 'workflows', 'live-anchor-checks.yml'),
    'utf8'
  );
  const alertJob = workflow.slice(workflow.indexOf('  open-issue-on-failure:'));
  const condition = alertJob.match(/^ {4}if: >\n((?: {6}.*\n)+)/m)[1];
  const env = [...alertJob.matchAll(/^ {10}([A-Z_]+): \$\{\{ (.+) \}\}$/gm)];
  const script = alertJob
    .split(/script: \|\n/)[1]
    // Injected below: the real module has its own tests above.
    .replace(/const \{ raiseAlert \} = await import\([^;]+;/, '');

  // The expressions used here read the same in JavaScript once the hyphenated
  // job ids are quoted. `failure()` looks at `result`, as GitHub does.
  function expression(source, needs) {
    const js = source.replace(/needs\.([\w-]+)/g, "needs['$1']");
    const failure = () => Object.values(needs).some((job) => job.result === 'failure');
    return new Function('needs', 'failure', `return (${js});`)(needs, failure);
  }

  /** What the alert job would raise, or `null` when it would not run. */
  async function alertFor({ degraded, tests }) {
    const needs = {
      'live-anchor-probe': { result: 'success', outputs: { degraded, summary: 'probe log' } },
      // `result` stays success because the job continues on error.
      'live-anchor-vitest': { result: 'success', outputs: tests ? { result: tests } : {} },
    };
    if (!expression(condition, needs)) return null;

    const raiseAlert = vi.fn();
    const AsyncFunction = (async () => {}).constructor;
    await new AsyncFunction('raiseAlert', 'github', 'context', 'core', 'process', script)(
      raiseAlert,
      {},
      { serverUrl: 'https://github.com', repo: { owner: 'o', repo: 'r' }, runId: 1 },
      {},
      { env: Object.fromEntries(env.map(([, name, from]) => [name, expression(from, needs)])) }
    );
    return raiseAlert.mock.calls[0][0].body;
  }

  const FAILED = 'Live-anchor check failed in `live-anchor-vitest`.';
  const row = (outcome) => `| \`live-anchor-vitest\` | ${outcome} |`;

  it('is raised when only the tests fail and no anchor is degraded', async () => {
    const body = await alertFor({ degraded: '0', tests: 'failure' });

    expect(body).toContain(FAILED);
    expect(body).toContain(row('failure'));
    expect(body).toContain('| `live-anchor-probe` | success |');
    expect(body).not.toContain('reported as degraded');
  });

  it('is not raised when the tests pass and no anchor is degraded', async () => {
    expect(await alertFor({ degraded: '0', tests: 'success' })).toBeNull();
  });

  it('names no failed job when anchors are degraded and the tests pass', async () => {
    const body = await alertFor({ degraded: '2', tests: 'success' });

    expect(body).toContain('2 anchor(s) reported as degraded.');
    expect(body).toContain(row('success'));
    expect(body).not.toContain('failed in');
  });

  it('reports both when anchors are degraded and the tests fail', async () => {
    const body = await alertFor({ degraded: '2', tests: 'failure' });

    expect(body).toContain(FAILED);
    expect(body).toContain('2 anchor(s) reported as degraded.');
    expect(body).toContain(row('failure'));
  });

  it('is raised when an earlier step fails and the tests never run', async () => {
    const body = await alertFor({ degraded: '0', tests: 'skipped' });

    expect(body).toContain(FAILED);
    expect(body).toContain(row('skipped'));
  });

  it('is raised, not reported as success, when the test job publishes no outcome', async () => {
    const body = await alertFor({ degraded: '0', tests: '' });

    expect(body).toContain(FAILED);
    expect(body).toContain(row('no result'));
  });

  it('reads the outcome of the test step', () => {
    expect(workflow).toContain('result: ${{ steps.run.outcome }}');
    expect(workflow).toMatch(/^ {8}id: run$/m);
  });

  it('never blocks a merge', () => {
    const triggers = workflow.slice(
      workflow.indexOf('\non:\n'),
      workflow.indexOf('\npermissions:')
    );
    expect([...triggers.matchAll(/^ {2}(\w+):/gm)].map(([, name]) => name)).toEqual([
      'schedule',
      'workflow_dispatch',
    ]);
    expect(workflow).toMatch(/^ {4}continue-on-error: true$/m);
  });
});
