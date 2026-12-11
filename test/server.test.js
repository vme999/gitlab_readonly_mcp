import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { readConfig } from '../src/gitlab.js';

test('configuration requires a valid GITLAB_TOKEN value', () => {
  const instance = 'https://gitlab.example.com';
  const env = { GITLAB_URL: instance };
  for (const token of [undefined, ' ', 'invalid token']) {
    assert.throws(() => readConfig({ ...env, GITLAB_TOKEN: token }), /Set GITLAB_TOKEN/);
  }
  assert.deepEqual(readConfig({ ...env, GITLAB_TOKEN: ' mock-token\n' }), {
    instance, token: 'mock-token',
  });
});

test('stdio tools read GitLab, paginate, and omit variable values', async t => {
  const requests = [];
  const mock = createServer((req, res) => {
    const url = new URL(req.url, 'http://' + req.headers.host);
    requests.push({ method: req.method, token: req.headers['private-token'], url });
    const reply = (data, status = 200, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(data));
    };
    const path = url.pathname;
    if (path === '/api/v4/projects') {
      if (url.searchParams.get('page') === '2') return reply([]);
      return reply([{ id: 42, path_with_namespace: 'team/demo', default_branch: 'main', unused: true }],
        200, { link: '</api/v4/projects?page=2>; rel="next"' });
    }
    if (path === '/api/v4/projects/team%2Fdemo') return reply({ id: 42, default_branch: 'main' });
    if (path === '/api/v4/projects/team%2Fdemo/repository/files/docs%2Fsample.md') {
      return reply({ size: 14, content: Buffer.from('one\ntwo\nthree\n').toString('base64') });
    }
    if (path === '/api/v4/projects/42/merge_requests/7/diffs') {
      return reply([{ old_path: 'a.txt', new_path: 'a.txt', diff: 'x'.repeat(13000) }], 200,
        { 'x-next-page': '2' });
    }
    if (path === '/api/v4/projects/42/variables' || path === '/api/v4/groups/9/variables') {
      return reply([{ key: 'TEST', value: 'mock-sensitive-value', masked: false, protected: true }]);
    }
    if (path === '/api/v4/users') return reply([{ id: 7, username: 'example', name: 'Example' }]);
    if (path === '/api/v4/projects/302') return reply({}, 302, { location: 'https://example.invalid' });
    return reply({ message: 'mock server body must not be exposed' }, 404);
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const instance = 'http://127.0.0.1:' + mock.address().port;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/cli.js', import.meta.url))],
    env: { GITLAB_URL: instance, GITLAB_TOKEN: 'mock-token' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'mock-gitlab-test', version: '1' });
  t.after(async () => {
    await client.close();
    await new Promise(resolve => mock.close(resolve));
  });
  await client.connect(transport);

  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 37);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 37);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));

  async function call(name, args) {
    const result = await client.callTool({ name: 'gitlab_' + name, arguments: args });
    return { error: result.isError ?? false, data: JSON.parse(result.content[0].text) };
  }

  const projects = await call('list_projects', { search: 'team/demo' });
  assert.equal(projects.error, false);
  assert.equal(projects.data.next_page, 2);
  assert.equal(projects.data.items[0].path_with_namespace, 'team/demo');
  assert.equal(projects.data.items[0].unused, undefined);
  assert.equal((await call('list_projects', { page: 2 })).data.has_more, false);
  assert.equal(requests[0].url.searchParams.get('search_namespaces'), 'true');
  assert.equal(requests[0].url.searchParams.get('membership'), 'true');

  const beforeBatch = requests.length;
  const batch = await call('get_files', {
    project_id: instance + '/team/demo/-/blob/main/docs/sample.md',
    files: [{ file_path: 'docs/sample.md', start_line: 2, end_line: 2 }, { file_path: 'missing' }],
  });
  assert.equal(batch.error, false);
  assert.equal(batch.data.ref, 'main');
  assert.equal(batch.data.items[0].content, 'two');
  assert.equal(batch.data.items[0].total_lines, 3);
  assert.equal(batch.data.items[1].status, 404);
  assert.equal(requests.slice(beforeBatch).filter(req => req.url.pathname === '/api/v4/projects/team%2Fdemo').length, 1);

  const diff = await call('mr_changes', { project_id: '42', mr_iid: 7 });
  assert.equal(diff.data.next_page, 2);
  assert.equal(diff.data.items[0].truncated, true);
  assert.equal(diff.data.items[0].diff.length, 12000);
  for (const [name, args] of [['list_variables', { project_id: '42' }], ['list_group_variables', { group_id: '9' }]]) {
    const variables = await call(name, args);
    assert.deepEqual(variables.data.items, [{ key: 'TEST', masked: false, protected: true }]);
  }

  const users = await call('get_users', { usernames: ['Example'] });
  assert.equal(users.data.items[0].username, 'example');
  const wrongHost = await call('get_project', { project_id: 'https://example.invalid/team/demo' });
  assert.equal(wrongHost.error, true);
  assert.match(wrongHost.data.error, /configured GitLab instance/);
  const redirect = await call('get_project', { project_id: '302' });
  assert.equal(redirect.data.status, 302);
  const missing = await call('get_project', { project_id: '99' });
  assert.equal(missing.data.status, 404);
  assert.doesNotMatch(missing.data.error, /mock server body/);
  assert.ok(requests.every(req => req.method === 'GET' && req.token === 'mock-token'));
});
