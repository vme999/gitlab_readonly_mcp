// Use the same allowlists for nested objects as for top-level results.
const user = ['id', 'username', 'name', 'state', 'web_url'];
const commit = ['id', 'short_id', 'title', 'author_name', 'authored_date', 'committed_date', 'web_url'];
const pipeline = ['id', 'iid', 'project_id', 'status', 'ref', 'sha', 'source', 'name', 'created_at', 'updated_at', 'web_url'];
const note = ['id', 'type', 'author', 'body', 'note', 'created_at', 'updated_at', 'system', 'resolvable',
  'resolved', 'resolved_by', 'resolved_at', 'position', 'discussion_id', 'resolve_discussion'];
const approvals = ['id', 'iid', 'project_id', 'approved', 'approvals_required', 'approvals_left', 'approved_by',
  'approvals_before_merge', 'reset_approvals_on_push', 'selective_code_owner_removals', 'disable_overriding_approvers_per_merge_request',
  'merge_requests_author_approval', 'merge_requests_disable_committers_approval', 'require_password_to_approve',
  'require_reauthentication_to_approve', 'approvers', 'approver_groups', 'eligible_approvers'];
const nested = {
  author: user, assignees: user, reviewers: user, user, resolved_by: user, merged_by: user, closed_by: user,
  eligible_approvers: user, users: user, approved_by: ['user', ...user], approvers: ['user', ...user],
  groups: ['id', 'name', 'full_path'], approver_groups: ['group'], group: ['id', 'name', 'full_path'],
  commit, pipeline, head_pipeline: pipeline, last_pipeline: pipeline, notes: note,
  diff_refs: ['base_sha', 'head_sha', 'start_sha'],
  stats: ['additions', 'deletions', 'total'],
  milestone: ['id', 'iid', 'title', 'state', 'due_date', 'web_url'],
  position: ['old_path', 'new_path', 'old_line', 'new_line', 'position_type', 'base_sha', 'head_sha', 'start_sha'],
  release: ['tag_name', 'description'],
};

export const fields = {
  commit, pipeline, note, approvals,
  discussion: ['id', 'individual_note', 'notes'],
  rule: ['id', 'name', 'rule_type', 'approvals_required', 'approved', 'approved_by', 'users', 'groups',
    'eligible_approvers', 'contains_hidden_groups', 'applies_to_all_protected_branches'],
  job: ['id', 'name', 'stage', 'status', 'ref', 'allow_failure', 'failure_reason', 'duration', 'web_url'],
  tag: ['name', 'message', 'target', 'commit', 'release', 'protected', 'created_at'],
  release: ['name', 'tag_name', 'description', 'created_at', 'released_at', 'author', 'commit', 'upcoming_release'],
  mrDetail: ['description', 'project_id', 'source_project_id', 'target_project_id', 'sha', 'diff_refs',
    'detailed_merge_status', 'merge_status', 'has_conflicts', 'blocking_discussions_resolved', 'head_pipeline', 'merged_at'],
  issueDetail: ['description', 'project_id', 'issue_type', 'milestone', 'due_date', 'closed_at', 'confidential'],
};

const extra = {
  mr: ['milestone', 'merge_commit_sha', 'squash_commit_sha', 'merged_by', 'closed_at', 'closed_by', 'merge_error',
    'changes_count', 'user_notes_count', 'squash', 'should_remove_source_branch', 'pipeline'],
  issue: ['closed_by', 'weight', 'severity', 'discussion_locked', 'user_notes_count'],
  commit: ['committer_name', 'created_at', 'status', 'last_pipeline'],
  pipeline: ['user', 'before_sha', 'tag', 'yaml_errors', 'started_at', 'finished_at', 'queued_duration', 'coverage'],
};

export function pick(value, keys, level) {
  const result = {};
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) continue;
    const item = value[key];
    if (nested[key] && item != null) {
      const select = entry => pick(entry, nested[key], level);
      result[key] = Array.isArray(item) ? item.map(select) : select(item);
    } else if (level === 'summary' && ['description', 'message', 'body', 'note'].includes(key) &&
               typeof item === 'string' && item.length > 4000) {
      result[key] = item.slice(0, /[\uDC00-\uDFFF]/.test(item[4000]) ? 3999 : 4000);
      result[key + '_truncated'] = true;
    } else {
      result[key] = item;
    }
  }
  return result;
}

export function detail(value, type, keys, level = 'summary') {
  return pick(value, level === 'full' ? [...keys, ...extra[type]] : keys, level);
}
