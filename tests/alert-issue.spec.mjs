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
