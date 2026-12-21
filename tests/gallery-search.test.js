'use strict';

const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const startContentTest = require('./helpers/content-test');

async function engine(t) {
  const records = new Map();
  const writes = [];
  const upstream = process.env.GALLERY_TEST_MEILI_ORIGIN;
  if (upstream) assert.equal(new URL(upstream).hostname, '127.0.0.1');
  const root = '/indexes/gallery_templates_test';
  let settings;
  let failNext = false;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    const body = raw.length ? JSON.parse(raw) : undefined;
    const respond = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    if (req.method === 'POST' && path === root + '/documents' && failNext) {
      failNext = false;
      return respond(503, { code: 'unavailable' });
    }
    if (req.method === 'POST' && path === root + '/documents') {
      writes.push(body.map(doc => doc.documentId));
      for (const doc of body) records.set(doc.documentId, doc);
    }
    if (req.method === 'POST' && path === root + '/documents/delete-batch') {
      for (const id of body) records.delete(id);
    }
    if (upstream) {
      const result = await fetch(upstream + req.url, {
        method: req.method,
        headers: { 'Content-Type': 'application/json' },
        body: raw.length ? raw : undefined,
      });
      return respond(result.status, await result.json());
    }
    if (path === '/indexes' && req.method === 'POST') {
      settings = {};
    } else if (path === root + '/settings' && req.method === 'GET') {
      return settings ? respond(200, settings) : respond(404, { code: 'index_not_found' });
    } else if (path === root + '/settings') {
      settings = body;
    } else if (path === root + '/documents' && req.method === 'GET') {
      return respond(200, { results: [...records.values()] });
    } else if (path === '/tasks/1') {
      return respond(200, { status: 'succeeded' });
    }
    return respond(202, { taskUid: 1 });
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  const host = 'http://127.0.0.1:' + server.address().port;
  return {
    host, records, writes, failNext: () => { failNext = true; },
    async find(query) {
      if (!upstream) return [...records.values()].filter(doc => doc.taxonomy.includes(query)).map(doc => doc.documentId);
      const result = await fetch(host + root + '/search', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q: query }),
      });
      assert.equal(result.status, 200);
      return (await result.json()).hits.map(hit => hit.documentId);
    },
  };
}

test('Gallery indexes published changes and related labels by document ID with durable retries', { timeout: 60000 }, async t => {
  const meili = await engine(t);
  const { app } = await startContentTest(t);
  const templates = app.documents('api::template.template');
  const metrics = app.documents('api::metric.metric');
  const jobs = app.db.query('api::gallery-search-job.gallery-search-job');
  const worker = app.service('api::gallery.search-sync');
  const image = await app.db.query('plugin::upload.file').create({ data: {
    name: 'cover.png', hash: 'cover', ext: '.png', mime: 'image/png', size: 1, url: '/uploads/cover.png', provider: 'local',
  } });
  const metric = await metrics.create({ data: {
    name: 'Baseline Metric', code: 'baseline', aliases: [{ tag: 'baselineword' }],
    translations: [{ language: 'zh-TW', label: '起始指標', aliases: [{ tag: '起始別名' }] }],
  } });
  const create = (slug, related = []) => templates.create({ status: 'published', data: {
    slug, name: slug, description: 'A dashboard', author: 'Gallery',
    language: 'zh-tw', scenario: 'Financial Performance', industry: 'Financial',
    product: 'FineBI', template_status: 'public', free: true, featured: false,
    template_link: 'https://example.test/template', supported_version: '6.1',
    thumbnail: image.id, seo: { metaTitle: slug, metaDescription: 'Template description' },
    metrics: related, search_keywords: [{ tag: 'keywordword' }], business_questions: [{ question: 'A business question?' }],
  } });
  const first = await create('first', [metric.documentId]);
  const unaffected = await create('unaffected');
  app.config.set('gallery.search', { host: meili.host, key: 'integration-only', index: 'gallery_templates_test' });
  await worker.drain();
  assert.equal(meili.records.size, 2, 'startup fills an empty index from published templates');
  assert.deepEqual(meili.records.get(first.documentId).searchKeywords, ['keywordword']);
  assert.deepEqual(meili.records.get(first.documentId).businessQuestions, ['A business question?']);
  assert.deepEqual(await meili.find('起始別名'), [first.documentId]);
  await worker.drain();
  assert.equal(meili.writes.length, 1, 'idle runs do not repeat the initial import');
  const restarted = () => require('../src/api/gallery/services/search-sync')({ strapi: app }).drain();
  await restarted();
  assert.equal(meili.writes.length, 1, 'reconciliation leaves matching documents alone');

  const second = await create('second', [metric.documentId]);
  await worker.drain();
  assert.deepEqual(meili.writes.at(-1), [second.documentId]);
  await templates.update({ documentId: first.documentId, data: { summary: 'Draft summary' } });
  assert.equal(await jobs.count(), 0);
  await templates.publish({ documentId: first.documentId });
  await worker.drain();
  assert.equal(meili.records.get(first.documentId).summary, 'Draft summary');

  await assert.rejects(app.db.transaction(async () => {
    await metrics.update({ documentId: metric.documentId, data: { name: 'Rolled back' } });
    throw new Error('rollback test');
  }), /rollback test/);
  assert.equal(await jobs.count(), 0, 'outbox rolls back with the edit');

  await metrics.update({ documentId: metric.documentId, data: {
    name: 'Renamed Metric', aliases: [{ tag: 'renamedword' }], translations: [],
  } });
  assert.equal(await jobs.count(), 2);
  meili.failNext();
  await worker.drain();
  assert.equal(await jobs.count(), 2, 'failed writes retain both jobs');
  assert.equal(await meili.find('baselineword').then(ids => ids.length), 2);
  await jobs.updateMany({ where: { attempts: 1 }, data: { availableAt: new Date(0) } });
  await worker.drain();
  assert.equal(await jobs.count(), 0);
  assert.deepEqual(new Set(meili.writes.at(-1)), new Set([first.documentId, second.documentId]));
  assert.equal((await meili.find('baselineword')).length, 0);
  assert.equal((await meili.find('renamedword')).length, 2);

  await templates.update({ documentId: first.documentId, status: 'published', data: { metrics: { set: [] } } });
  await worker.drain();
  assert.deepEqual(await meili.find('renamedword'), [second.documentId]);
  await metrics.delete({ documentId: metric.documentId });
  await worker.drain();
  assert.equal((await meili.find('renamedword')).length, 0);
  assert.deepEqual(meili.writes.at(-1), [second.documentId], 'taxonomy deletion refreshes old references');

  await templates.unpublish({ documentId: first.documentId });
  await templates.update({ documentId: second.documentId, status: 'published', data: { template_status: 'private' } });
  await worker.drain();
  assert.deepEqual([...meili.records.keys()], [unaffected.documentId]);
  // An out-of-band database correction is picked up by an ID-level reconciliation.
  await app.db.query('api::template.template').update({
    where: { documentId: unaffected.documentId, publishedAt: { $notNull: true } },
    data: { summary: 'Corrected outside Document Service' },
  });
  assert.equal(await jobs.count(), 0);
  await restarted();
  assert.equal(meili.records.get(unaffected.documentId).summary, 'Corrected outside Document Service');
  assert.deepEqual(meili.writes.at(-1), [unaffected.documentId]);
  await templates.delete({ documentId: unaffected.documentId });
  await worker.drain();
  assert.equal(meili.records.size, 0);
});
