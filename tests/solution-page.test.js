'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const startContentTest = require('./helpers/content-test');

const UID = 'api::solution-page.solution-page';
const ROUTE = '/api/solution-pages';

test('Solution Page REST API stores localized MDX, file and SEO without exposing drafts', { timeout: 60000 }, async t => {
  const { app, call } = await startContentTest(t);
  await app.plugin('i18n').service('locales').create({ code: 'zh-Hant-TW', name: 'Chinese (Traditional, Taiwan)' });
  const retainedTables = await app.store.get({ type: 'core', key: 'persisted_tables' });
  assert.ok(retainedTables.includes('solution_pages'));
  assert.ok(retainedTables.includes('solution_pages_cmps'));

  const form = new FormData();
  form.append('files', new Blob(['%PDF-1.4\n%%EOF\n'], { type: 'application/pdf' }), 'solution-brief.pdf');
  const [file] = await call('/api/upload', { method: 'POST', form, status: 201 });
  const body = {
    path: 'manufacturing/lean-production',
    content: '## Overview\n\n<SolutionHero title="Lean production" />\n',
    downloadFile: file.id,
    seo: { metaTitle: 'Lean production', metaDescription: 'A manufacturing solution.' },
  };
  const draft = await call(ROUTE + '?locale=en&status=draft', { method: 'POST', data: body, status: 201 });
  assert.equal(draft.publishedAt, null);
  const listByPath = (locale, status = 'published', routePath = body.path) => call(ROUTE + '?' + new URLSearchParams({
    locale, status, 'filters[path][$eq]': routePath, 'populate[0]': 'downloadFile', 'populate[1]': 'seo',
  }));
  assert.deepEqual(await listByPath('en'), []);
  assert.equal((await listByPath('en', 'draft'))[0].content, body.content);
  await call(ROUTE + '?locale=en&status=draft', { method: 'POST', data: body, status: 400 });
  await call(ROUTE + '?locale=en&status=draft', { method: 'POST', data: { ...body, path: '/solutions/lean-production' }, status: 400 });

  const translated = await call(`${ROUTE}/${draft.documentId}?locale=zh-Hant-TW&status=draft`, {
    method: 'PUT', data: { ...body, content: '# 精實生產', downloadFile: null, seo: { metaTitle: '精實生產', metaDescription: '製造業解決方案' } },
  });
  assert.equal(translated.documentId, draft.documentId);
  await app.documents(UID).publish({ documentId: draft.documentId, locale: 'en' });
  const [published] = await listByPath('en');
  assert.equal(published.downloadFile.mime, 'application/pdf');
  assert.equal(published.seo.metaTitle, body.seo.metaTitle);
  assert.equal(published.content, body.content);
  assert.deepEqual(await listByPath('zh-Hant-TW'), []);
  await app.documents(UID).publish({ documentId: draft.documentId, locale: 'zh-Hant-TW' });
  const [taiwan] = await listByPath('zh-Hant-TW');
  assert.equal(taiwan.content, '# 精實生產');
  assert.equal(taiwan.downloadFile, null);

  const newPath = 'manufacturing/lean-operations';
  await call(`${ROUTE}/${draft.documentId}?locale=en&status=draft`, { method: 'PUT', data: { path: newPath } });
  assert.equal((await listByPath('en'))[0].documentId, draft.documentId);
  assert.deepEqual(await listByPath('en', 'published', newPath), []);
  await call(ROUTE + '?locale=en&status=draft', { method: 'POST', data: body, status: 400 });
  await call(ROUTE + '?locale=en&status=draft', { method: 'POST', data: { ...body, path: newPath }, status: 400 });
});
