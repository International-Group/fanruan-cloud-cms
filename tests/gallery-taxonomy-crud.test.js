'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const startContentTest = require('./helpers/content-test');

const taxonomies = {
  'analysis-method': 'analysis-methods',
  'business-topic': 'business-topics',
  'chart-type': 'chart-types',
  department: 'departments',
  industry: 'industries',
  metric: 'metrics',
};

test('Gallery taxonomies accept only API token writes with the matching action scope', { timeout: 60000 }, async t => {
  const { app, call } = await startContentTest(t);
  const tokenService = app.service('admin::api-token');
  const actions = ['create', 'update', 'delete'];
  const { accessKey } = await tokenService.create({
    name: 'Gallery taxonomy editor',
    type: 'custom',
    permissions: Object.keys(taxonomies).flatMap(type => {
      const uid = `api::${type}.${type}`;
      return ['find', 'findOne', ...actions].map(action => `${uid}.${action}`);
    }),
  });
  const { accessKey: readKey } = await tokenService.create({ name: 'Read only', type: 'read-only' });
  const publicRole = await app.db.query('plugin::users-permissions.role').findOne({ where: { type: 'public' } });
  const origin = `http://127.0.0.1:${app.server.httpServer.address().port}`;
  const request = (path, method, key, data) => fetch(origin + path, {
    method,
    headers: {
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
    },
    body: data ? JSON.stringify({ data }) : undefined,
  });

  for (const [type, endpoint] of Object.entries(taxonomies)) {
    const uid = `api::${type}.${type}`;
    for (const action of ['find', ...actions]) {
      await app.db.query('plugin::users-permissions.permission').create({ data: { action: `${uid}.${action}`, role: publicRole.id } });
    }
    const path = '/api/' + endpoint;
    const data = { name: 'MCP integration test', code: 'mcp-test-' + type };
    const result = await request(path, 'POST', accessKey, data);
    assert.equal(result.status, 201, type);
    const { data: { documentId } } = await result.json();
    const document = path + '/' + documentId;
    assert.equal((await request(path, 'GET')).status, 200, 'existing public reads still work');
    for (const key of [undefined, readKey]) {
      assert.equal((await request(path, 'POST', key, data)).status, 403, type);
      assert.equal((await request(document, 'PUT', key, { name: 'Rejected' })).status, 403, type);
      assert.equal((await request(document, 'DELETE', key)).status, 403, type);
    }
    const updated = await request(document, 'PUT', accessKey, { name: 'Updated' });
    assert.equal(updated.status, 200, type);
    assert.equal((await call(document)).name, 'Updated');
    assert.equal((await request(document, 'DELETE', accessKey)).status, 204, type);
    assert.equal((await request(document, 'GET', readKey)).status, 404, type);
  }
});
