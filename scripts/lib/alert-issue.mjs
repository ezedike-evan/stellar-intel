// One open alert issue per problem (#2362). A workflow names the kind of
// failure in an undated title; while an issue of that kind is open, later
// failures comment on it. Closing it lets the next failure open a new one.
//
// Loaded by `actions/github-script` steps, so the job must check the repository
// out first.

// Titles used to end in the day they were opened; those issues still count.
const DATE_SUFFIX = / — \d{4}-\d{2}-\d{2}$/;

/**
 * The oldest open issue of this kind, if there is one.
 *
 * @param {Array<{ number: number, title: string, state: string, pull_request?: object }>} issues
 * @param {string} title the kind, without a date
 */
export function findOpenAlert(issues, title) {
  return issues
    .filter(
      (issue) =>
        issue.state === 'open' &&
        // The issues API returns pull requests too.
        !issue.pull_request &&
        issue.title.replace(DATE_SUFFIX, '') === title
    )
    .sort((a, b) => a.number - b.number)[0];
}

/**
 * Comment on the open alert of this kind, or open one.
 *
 * @param {object} options
 * @param {any} options.github the github-script client
 * @param {any} options.context the github-script context
 * @param {any} options.core the github-script logger
 * @param {string} options.title the kind, without a date
 * @param {string} options.label the label open alerts are searched under
 * @param {string[]} [options.extraLabels] added, with `label`, to a new issue
 * @param {string} options.body the body of a new issue
 * @param {string} [options.comment] posted on an open one; defaults to `body`
 */
export async function raiseAlert({
  github,
  context,
  core,
  title,
  label,
  extraLabels = [],
  body,
  comment = body,
}) {
  const { owner, repo } = context.repo;

  // Every page: some of these labels are also on ordinary issues, which would
  // push an old alert off the first one.
  const issues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    labels: label,
    per_page: 100,
  });
  const open = findOpenAlert(issues, title);

  if (open) {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: open.number,
      body: comment,
    });
    core.info(`Commented on existing issue #${open.number}`);
    return;
  }

  const { data: created } = await github.rest.issues.create({
    owner,
    repo,
    title,
    body,
    labels: [label, ...extraLabels],
  });
  core.info(`Opened issue #${created.number}`);
}
