/** The pull request number in a URL like `.../pull/42` (GitHub), `.../merge_requests/42` (GitLab), `.../pull-requests/42` (Bitbucket). */
export function prNumber(url: string): number | undefined {
  const match = /\/(?:pulls?|merge_requests|pull-requests)\/(\d+)/.exec(url);
  return match ? Number(match[1]) : undefined;
}
