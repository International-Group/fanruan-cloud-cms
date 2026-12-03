'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { once } = require('node:events');

// Real Strapi, real isolated SQLite database and private disk. Never load the project's .env or database.
for (const storageProvider of ['local', 's3']) test(`Gallery HTTP lifecycle, authorization, private uploads, publication and version isolation (${storageProvider})`, { timeout: 120000 }, async t => {
  const remote = storageProvider === 's3' ? require('./helpers/gallery-s3')(t) : null;
  const source = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-integration-'));
  for (const name of ['src', 'config']) fs.cpSync(path.join(source, name), path.join(dir, name), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public/uploads'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.symlinkSync(path.join(source, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.copyFileSync(path.join(source, 'package.json'), path.join(dir, 'package.json'));
  let accountAvatar = 'https://media.example.test/account-photo-v1.png';
  const account = http.createServer((req, res) => {
    const user = { 'Bearer creator': { uid: 'creator', name: 'Test Creator', avatar: accountAvatar, email: 'creator@example.test', emailVerified: true }, 'Bearer other': { uid: 'other' }, 'Bearer reviewer': { uid: 'reviewer' } }[req.headers.authorization];
    res.writeHead(user ? 200 : 401, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(user || {}));
  }).listen(0, '127.0.0.1');
  await once(account, 'listening');
  const previous = { nodeEnv: process.env.NODE_ENV, cwd: process.cwd(), envPath: process.env.ENV_PATH, telemetry: process.env.STRAPI_TELEMETRY_DISABLED };
  process.env.NODE_ENV = 'test';
  process.env.ENV_PATH = path.join(dir, 'no-environment-file');
  process.env.STRAPI_TELEMETRY_DISABLED = 'true';
  process.chdir(dir);
  const write = (file, value) => fs.writeFileSync(path.join(dir, 'config', file), value);
  write('database.js', `module.exports=()=>({connection:{client:'sqlite',connection:{filename:${JSON.stringify(path.join(dir, 'data/test.db'))}},useNullAsDefault:true}});`);
  write('server.js', "module.exports=()=>({host:'127.0.0.1',port:0,app:{keys:['gallery-test-key-a','gallery-test-key-b']}});");
  write('admin.js', "module.exports=()=>({serveAdminPanel:false,auth:{secret:'test-admin-secret'},apiToken:{salt:'test-api-salt'},transfer:{token:{salt:'test-transfer-salt'}},secrets:{encryptionKey:'test-encryption-key'}});");
  write('plugins.js', "module.exports=()=>({cloud:{enabled:false},upload:{config:{provider:'local'}},'users-permissions':{config:{jwtSecret:'test-jwt-secret'}}});");
  write('gallery.js', `module.exports=()=>({storageProvider:${JSON.stringify(storageProvider)},s3:{bucket:'gallery-private-test',region:'test-region-1',prefix:'gallery-private',accessKeyId:'test-key',secretAccessKey:'test-secret'},accountApiUrl:'http://127.0.0.1:${account.address().port}',publicUrl:'http://127.0.0.1:1337/api',reviewerIds:['reviewer'],storageDir:${JSON.stringify(path.join(dir, 'private'))},signingSecret:'integration-test-asset-secret-at-least-32-chars',signedUrlSeconds:900,siteUrl:'https://gallery.example.test',mail:{enabled:false,intervalMs:3600000,maxAttempts:8}});`);
  const { createStrapi } = require('@strapi/strapi');
  const app = createStrapi({ appDir: dir, distDir: dir, autoReload: false });
  t.after(async () => {
    await app.destroy(); account.closeAllConnections(); await new Promise(resolve => account.close(resolve));
    process.chdir(previous.cwd);
    for (const [key, value] of [['NODE_ENV', previous.nodeEnv], ['ENV_PATH', previous.envPath], ['STRAPI_TELEMETRY_DISABLED', previous.telemetry]]) value === undefined ? delete process.env[key] : process.env[key] = value;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(app.dirs.app.root, dir);
  assert.equal(app.config.get('database.connection.connection.filename'), path.join(dir, 'data/test.db'));
  await app.load();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.httpServer.address().port}`;
  app.config.set('gallery.publicUrl', `${origin}/api`);
  // The service captures its config object on first use, after the runtime port is known.
  const call = async (url, { user = 'creator', method = 'GET', body, key, status = 200 } = {}) => {
    const headers = { ...(user ? { Authorization: `Bearer ${user}` } : {}), ...(key ? { 'Idempotency-Key': key } : {}) };
    if (body && !(body instanceof FormData)) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${origin}/api${url}`, { method, headers, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    assert.equal(res.status, status, `${method} ${url}: ${text.slice(0, 1200)}`);
    return text ? JSON.parse(text).data : undefined;
  };
  const profile = { revision: 0, handle: 'test-creator', displayName: 'Test Creator', bio: 'Hello', country: 'SG', showCountry: false, job: 'Designer', organization: '', goals: ['share_work'], hireMe: false, contactUrl: 'https://example.com/private', avatarUrl: '', bannerUrl: '', website: '', socialLinks: {} };
  await call('/gallery/me', { user: null, status: 401 });
  await call('/gallery/me', { user: 'invalid', status: 401 });
  await call('/admin/gallery/submissions', { status: 403 });
  assert.equal((await call('/gallery/me')).needsOnboarding, true);
  const draft = { revision: 0, title: 'Dashboard', description: 'An example dashboard', product: 'FineBI', supportedVersion: '6.1', language: 'en-us', industry: 'Learning', scenario: 'Operational Excellence', instructions: '', authorName: 'Creator', rightsConfirmed: true };
  await call('/gallery/submissions', { method: 'POST', body: draft, key: 'blocked', status: 422 });
  let p = await call('/gallery/profile/me', { method: 'PUT', body: profile });
  await call('/gallery/profile/me', { method: 'PUT', body: { ...p, handle: 'changed-handle' }, status: 409 });
  await call('/gallery/profile/me', { method: 'PUT', body: profile, status: 409 });
  await call('/gallery/profile/me', { user: 'other', method: 'PUT', body: profile, status: 409 });
  assert.equal((await call('/gallery/me')).profileHandle, 'test-creator');
  const ops = app.service('api::gallery.creator-operations');
  const creatorType = 'api::gallery-creator.gallery-creator';
  const badgeType = 'api::gallery-badge.gallery-badge';
  const cmConfig = await app.plugin('content-manager').service('content-types').findConfiguration(app.contentTypes[creatorType]);
  assert.equal(cmConfig.settings.mainField, 'displayName');
  assert.equal(cmConfig.metadatas.canSubmit.edit.label, '允许投稿');
  let operatorAuthor = await app.db.query(creatorType).findOne({ where: { accountUid: 'creator' } });
  assert.equal(operatorAuthor.displayName, profile.displayName);
  assert.equal((await call('/gallery/me')).canSubmit, true);
  const badge = await app.documents(badgeType).create({ data: { code: 'verified-creator', name: 'Verified creator', color: 'blue', enabled: true } });
  await app.documents(creatorType).update({ documentId: operatorAuthor.documentId, data: { badges: { connect: [{ documentId: badge.documentId }] }, internalNotes: 'operator-private-note', internalTags: 'priority' } });
  const badgesPortfolio = await call('/gallery/creators/test-creator', { user: null });
  assert.equal(badgesPortfolio.profile.badges.length, 1);
  assert.equal(badgesPortfolio.profile.badges[0].code, 'verified-creator');
  assert.ok(!JSON.stringify(badgesPortfolio).includes('operator-private-note'));
  for (const key of ['accountUid','canSubmit','canReview','internalTags','internalNotes']) assert.equal(key in badgesPortfolio.profile, false);
  await app.documents(badgeType).update({ documentId: badge.documentId, data: { enabled: false } });
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).profile.badges.length, 0);
  await app.documents(badgeType).update({ documentId: badge.documentId, data: { enabled: true } });
  await assert.rejects(app.documents(creatorType).update({ documentId: operatorAuthor.documentId, data: { accountUid: 'other' } }), /cannot be changed/);
  await assert.rejects(app.documents(creatorType).delete({ documentId: operatorAuthor.documentId }), /instead of deleting/);
  const staff = await app.db.query(creatorType).findOne({ where: { accountUid: 'reviewer' } });
  await app.documents(creatorType).update({ documentId: staff.documentId, data: { canReview: false } });
  await ops.initialize();
  await call('/admin/gallery/submissions', { user: 'reviewer', status: 403 });
  assert.equal((await call('/gallery/me', { user: 'reviewer' })).canReview, false, 'environment allowlist must not override a revoked permission');
  await app.documents(creatorType).update({ documentId: staff.documentId, data: { canReview: true } });
  await call('/admin/gallery/submissions', { user: 'reviewer' });
  const industry = await app.documents('api::industry.industry').create({ data: {
    name: 'Manufacturing', code: 'manufacturing',
    translations: [{ language: 'zh-tw', label: '製造業' }],
  } });
  const department = await app.documents('api::department.department').create({
    data: { name: 'Supply Chain', code: 'supply-chain' },
  });
  const classification = { industries: [industry.documentId], departments: [department.documentId] };
  const chart = await app.documents('api::chart-type.chart-type').create({ data: { name: 'Heatmap', code: 'heatmap' } });
  const method = await app.documents('api::analysis-method.analysis-method').create({ data: { name: 'ABC Analysis', code: 'abc-analysis' } });
  const businessQuestion = 'Which warehouse has the most aged stock?';
  const topics = app.documents('api::business-topic.business-topic');
  const parentTopic = await topics.create({ data: {
    name: 'Inventory Management', code: 'inventory-management',
    translations: [{ language: 'zh-tw', label: '庫存管理' }],
  } });
  const topic = await topics.create({ data: {
    name: 'Inventory Aging', code: 'inventory-aging', aliases: [{ tag: '庫存庫齡' }],
    parent: parentTopic.documentId,
    defaultLanguage: 'en-us', definition: 'Track how long stock has been held.',
    translations: [
      { language: 'zh-tw', label: '庫存帳齡分析', definition: '依入庫日期分組觀察存貨', aliases: [{ tag: '存貨帳齡' }] },
      { language: 'zh-cn', label: '库存账龄分析' },
      { language: 'ko', label: '재고 연령 분석', aliases: [{ tag: '재고 노후화' }] },
    ],
    ...classification,
  } });
  const replacementTopic = await topics.create({ data: {
    name: 'Inventory Planning', code: 'inventory-planning', parent: { connect: [parentTopic.documentId] },
  } });
  await assert.rejects(topics.create({
    data: { name: 'A third level', code: 'third-level', parent: topic.documentId },
  }), /one level of children/);
  assert.equal(await topics.count({ filters: { code: 'third-level' } }), 0);
  await assert.rejects(topics.update({
    documentId: topic.documentId, data: { parent: topic.documentId },
  }), /own parent/);
  await assert.rejects(topics.update({
    documentId: parentTopic.documentId, data: { parent: { set: [topic.documentId] } },
  }), /one level of children/);
  const anotherRoot = await topics.create({ data: { name: 'Warehousing', code: 'warehousing' } });
  await assert.rejects(topics.update({
    documentId: parentTopic.documentId, data: { parent: anotherRoot.documentId },
  }), /one level of children/);
  assert.equal((await topics.findOne({ documentId: parentTopic.documentId, populate: ['parent'] })).parent, null);
  assert.equal((await topics.findOne({ documentId: topic.documentId, populate: ['parent'] })).parent.documentId, parentTopic.documentId);
  const reparented = await topics.update({
    documentId: replacementTopic.documentId, data: { parent: { set: [anotherRoot.documentId] } }, populate: ['parent'],
  });
  assert.equal(reparented.parent.documentId, anotherRoot.documentId);
  const detached = await topics.update({
    documentId: replacementTopic.documentId, data: { parent: { set: [] } }, populate: ['parent'],
  });
  assert.equal(detached.parent, null);
  await topics.update({ documentId: replacementTopic.documentId, data: { parent: parentTopic.documentId } });
  const metricDocuments = app.documents('api::metric.metric');
  const metric = await metricDocuments.create({ data: { name: 'Inventory Turnover', code: 'inventory-turnover' } });
  const topicMetric = await metricDocuments.create({ data: {
    name: 'Aged Inventory Share', code: 'aged-inventory-share', metricKey: 'inventory.aged_share',
    calculationType: 'ratio', dataType: 'percentage', formula: 'aged_stock / total_stock',
    unit: '%', reviewStatus: 'reviewed', business_topics: [topic.documentId, parentTopic.documentId],
    ...classification,
    businessQuestions: [{ question: 'What share of stock is past its target age?' }],
    dimensions: [{ tag: 'Warehouse' }],
    requiredFields: [{ name: 'aged_stock', type: 'number' }],
    sources: [{ title: 'Inventory operations handbook' }],
  } });
  const siblingMetric = await metricDocuments.create({ data: {
    name: 'Demand Forecast Error', code: 'demand-forecast-error', reviewStatus: 'reviewed',
    business_topics: [replacementTopic.documentId],
  } });
  const parentMetric = await metricDocuments.create({ data: {
    name: 'Inventory Value', code: 'inventory-value', reviewStatus: 'reviewed',
    business_topics: [parentTopic.documentId],
  } });
  await metricDocuments.create({ data: {
    name: 'Unreviewed inventory metric', code: 'unreviewed-inventory-metric', business_topics: [topic.documentId],
  } });
  let s = await call('/gallery/submissions', { method: 'POST', body: draft, key: 'create-1', status: 201 });
  const versionType = 'api::gallery-submission-version.gallery-submission-version';
  const versionRows = app.db.query(versionType);
  const initialHistory = await call(`/gallery/submissions/${s.id}/versions`);
  assert.equal(initialHistory.pagination.total, 1);
  assert.equal(initialHistory.items[0].action, 'created');
  const firstVersionKey = initialHistory.items[0].id;
  await call(`/gallery/submissions/${s.id}/versions`, { user: 'other', status: 404 });
  await call(`/gallery/submissions/${s.id}/versions/${encodeURIComponent(firstVersionKey)}`, { user: 'other', status: 404 });
  await call(`/admin/gallery/submissions/${s.id}/versions`, { status: 403 });
  await call(`/gallery/submissions/${s.id}/versions`, { user: null, status: 401 });
  const historyConfig = await app.plugin('content-manager').service('content-types').findConfiguration(app.contentTypes[versionType]);
  assert.equal(historyConfig.metadatas.payload.edit.editable, false);
  const storedFirst = await versionRows.findOne({ where: { key: firstVersionKey } });
  await assert.rejects(app.documents(versionType).update({ documentId: storedFirst.documentId, data: { title: 'Tamper' } }), /read-only/);
  await assert.rejects(app.documents(versionType).delete({ documentId: storedFirst.documentId }), /read-only/);
  await assert.rejects(app.documents('api::gallery-submission.gallery-submission').update({ documentId: (await app.db.query('api::gallery-submission.gallery-submission').findOne({ where: { key: s.id } })).documentId, data: { reviewStatus: 'approved' } }), /read-only/);
  await app.documents(creatorType).update({ documentId: operatorAuthor.documentId, data: { canSubmit: false } });
  p = await call('/gallery/profile/me', { method: 'PUT', body: { ...p, displayName: 'Updated author', canSubmit: true, canReview: true, badges: [] } });
  operatorAuthor = await app.db.query(creatorType).findOne({ where: { accountUid: 'creator' }, populate: { badges: true } });
  assert.equal(operatorAuthor.displayName, 'Updated author');
  assert.equal(operatorAuthor.canSubmit, false, 'profile editing cannot change posting permissions');
  assert.equal(operatorAuthor.canReview, false);
  assert.equal(operatorAuthor.badges.length, 1);
  assert.equal(operatorAuthor.internalNotes, 'operator-private-note');
  assert.equal((await call('/gallery/me')).canSubmit, false);
  await call('/gallery/submissions', { method: 'POST', body: draft, key: 'blocked-by-operator', status: 403 });
  const blockedForm = new FormData(); blockedForm.append('kind', 'cover'); blockedForm.append('revision', String(s.revision));
  await call(`/gallery/submissions/${s.id}/assets`, { method: 'POST', body: blockedForm, key: 'blocked-upload', status: 403 });
  await call(`/gallery/submissions/${s.id}/submit`, { method: 'POST', body: { revision: s.revision }, key: 'blocked-submit', status: 403 });
  await call('/gallery/works/nonexistent/revisions', { method: 'POST', status: 403 });
  await app.documents(creatorType).update({ documentId: operatorAuthor.documentId, data: { canSubmit: true } });
  assert.equal((await call('/gallery/submissions', { method: 'POST', body: draft, key: 'create-1', status: 201 })).id, s.id);
  await call('/gallery/submissions', { method: 'POST', body: { ...draft, title: 'Changed' }, key: 'create-1', status: 409 });
  await call(`/gallery/submissions/${s.id}`, { user: 'other', status: 404 });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { ...draft, revision: 0 }, status: 409 });
  await call(`/gallery/submissions/${s.id}/submit`, { method: 'POST', body: { revision: s.revision }, key: 'incomplete', status: 422 });
  const sharp = require('sharp');
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#22aa88' } }).png().toBuffer();
  const bannerForm = () => { const form = new FormData(); form.append('file', new Blob([png]), 'banner.png'); return form; };
  await call('/gallery/profile/avatar', { method: 'POST', body: bannerForm(), key: 'avatar-removed', status: 410 });
  await assert.rejects(app.service('api::gallery.gallery').profileUpload({ owner: 'creator' }, 'avatar', null, 'direct-avatar'), /account settings/);
  const banner = await call('/gallery/profile/banner', { method: 'POST', body: bannerForm(), key: 'banner' });
  assert.equal((await call('/gallery/profile/banner', { method: 'POST', body: bannerForm(), key: 'banner' })).bannerUrl, banner.bannerUrl);
  assert.equal((await fetch(banner.bannerUrl)).status, 404);
  p = await call('/gallery/profile/me', { method: 'PUT', body: { ...p, bannerUrl: banner.bannerUrl, avatarUrl: 'javascript:malicious-ignored' } });
  assert.equal(p.avatarUrl, accountAvatar, 'Gallery profile input cannot replace the account avatar');
  assert.equal((await fetch(banner.bannerUrl)).status, 200);
  await call('/gallery/profile/me', { user: 'other', method: 'PUT', body: { ...profile, handle: 'other-creator', bannerUrl: banner.bannerUrl }, status: 422 });
  const profileRows = app.db.query('api::gallery-profile.gallery-profile');
  const legacyProfile = await profileRows.findOne({ where: { owner: 'creator' } });
  await profileRows.update({ where: { id: legacyProfile.id }, data: { payload: { ...legacyProfile.payload, avatarUrl: banner.bannerUrl } } });
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).profile.avatarUrl, '', 'legacy Gallery avatar URLs should use a placeholder until account sync');
  const avatarRevision = p.revision;
  accountAvatar = 'https://media.example.test/account-photo-v2.png';
  const syncedPhoto = await call('/gallery/profile/me');
  assert.equal(syncedPhoto.avatarUrl, accountAvatar);
  assert.equal(syncedPhoto.profile.avatarUrl, accountAvatar);
  assert.equal(syncedPhoto.profile.revision, avatarRevision, 'account photo cache refresh must not conflict with unsaved Gallery edits');
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).profile.avatarUrl, accountAvatar);
  assert.equal((await call('/gallery/me')).avatarUrl, accountAvatar);
  // Saving a form loaded before the account change must not restore its old photo.
  p = await call('/gallery/profile/me', { method: 'PUT', body: { ...p, bio: 'Keep this Gallery edit', avatarUrl: 'https://untrusted.example.test/not-the-account-photo.png' } });
  assert.equal(p.avatarUrl, accountAvatar);
  assert.equal(p.bio, 'Keep this Gallery edit');
  accountAvatar = '';
  const noPhoto = await call('/gallery/profile/me');
  assert.equal(noPhoto.profile.avatarUrl, '');
  p = await call('/gallery/profile/me', { method: 'PUT', body: { ...p, avatarUrl: banner.bannerUrl } });
  assert.equal(p.avatarUrl, '', 'an account without a photo can save and cannot set a Gallery avatar');
  accountAvatar = 'javascript:invalid-account-avatar';
  assert.equal((await call('/gallery/profile/me')).avatarUrl, '');
  accountAvatar = 'https://media.example.test/account-photo-v3.png';
  await call('/gallery/me');
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).profile.avatarUrl, accountAvatar);

  const upload = async (kind, bytes, filename, status = 200, key = `upload-${kind}-${s.revision}`) => {
    const form = new FormData(); form.append('kind', kind); form.append('revision', String(s.revision)); form.append('file', new Blob([bytes]), filename);
    return call(`/gallery/submissions/${s.id}/assets`, { method: 'POST', body: form, key, status });
  };
  await upload('cover', Buffer.from('<script>alert(1)</script>'), 'fake.png', 422);
  s = await upload('cover', png, 'cover.png');
  const coverRevision = s.revision;
  // A response lost after an upload committed must be safely replayable after
  // another metadata save, returning the latest revision without duplicating files.
  s = await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { ...draft, revision: s.revision } });
  const savedRevision = s.revision;
  s = await upload('cover', png, 'cover.png', 200, `upload-cover-${coverRevision - 1}`);
  assert.equal(s.revision, savedRevision);
  assert.equal(s.assets.length, 1);
  const replayedCreate = await call('/gallery/submissions', { method: 'POST', body: draft, key: 'create-1', status: 201 });
  assert.equal(replayedCreate.revision, savedRevision);
  assert.equal(replayedCreate.assets.length, 1);
  const afterUploadHistory = await call(`/gallery/submissions/${s.id}/versions?limit=100`);
  assert.equal(afterUploadHistory.pagination.total, savedRevision, 'failed writes and idempotent replays must not create versions');
  const coverSnapshot = afterUploadHistory.items.find(v => v.revision === coverRevision);
  assert.equal(coverSnapshot.action, 'asset_uploaded');
  const uploadedVersion = await call(`/gallery/submissions/${s.id}/versions/${encodeURIComponent(coverSnapshot.id)}`);
  assert.equal(uploadedVersion.snapshot.assets.length, 1, 'upload versions capture final attachment state, not the CAS placeholder');
  assert.equal((await call(`/gallery/submissions/${s.id}/versions/${encodeURIComponent(firstVersionKey)}`)).snapshot.assets.length, 0);
  assert.equal('owner' in uploadedVersion, false);
  assert.equal('actorUid' in uploadedVersion, false);
  const cover = s.assets[0];
  const privatePath = new URL(cover.url);
  assert.equal((await fetch(`${origin}${privatePath.pathname}`)).status, 404);
  assert.equal((await fetch(cover.url)).status, 200);
  assert.equal((await fetch(cover.url.replace(/signature=[^&]+/, `signature=${'0'.repeat(64)}`))).status, 404);
  await upload('template', Buffer.from('MZfake executable'), 'fake.mbi', 422);
  await upload('template', Buffer.from([80, 75, 3, 4, 0, 0]), 'broken.mbi', 422);
  assert.equal((await call(`/gallery/submissions/${s.id}`)).revision, s.revision);
  s = await upload('template', Buffer.from('UEsDBBQAAAAIAJaNYl3S3yBKEQAAAA8AAAAOAAAAZGFzaGJvYXJkLmpzb26rVspLzE1VslIqSS0uUaoFAFBLAQIUAxQAAAAIAJaNYl3S3yBKEQAAAA8AAAAOAAAAAAAAAAAAAACAAQAAAABkYXNoYm9hcmQuanNvblBLBQYAAAAAAQABADwAAAA9AAAAAAA=', 'base64'), 'sample.mbi');
  let pending = await call(`/gallery/submissions/${s.id}/submit`, { method: 'POST', body: { revision: s.revision }, key: 'submit-1' });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { ...draft, revision: pending.revision }, status: 409 });
  await call(`/admin/gallery/submissions/${s.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'changes_requested', reason: '' }, key: 'no-reason', status: 422 });
  s = await call(`/admin/gallery/submissions/${s.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'changes_requested', reason: 'Improve description' }, key: 'changes' });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { revision: s.revision, businessTopics: [metric.documentId] }, status: 422 });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { revision: s.revision, industries: [department.documentId] }, status: 422 });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { revision: s.revision, summary: 'a'.repeat(241) }, status: 422 });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { revision: s.revision, chartTypes: [method.documentId] }, status: 422 });
  await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: { revision: s.revision, businessQuestions: ['a'.repeat(501)] }, status: 422 });
  s = await call(`/gallery/submissions/${s.id}`, { method: 'PATCH', body: {
    ...draft, revision: s.revision, description: '改进后的简介\n第二行 {不要执行}',
    summary: '  Compare inventory across warehouses.  ',
    businessTopics: [topic.documentId, topic.documentId], metrics: [metric.documentId],
    businessQuestions: [businessQuestion], searchKeywords: [' Stock ageing ', 'Stock ageing', '庫存積壓'],
    chartTypes: [chart.documentId], analysisMethods: [method.documentId],
    ...classification,
  } });
  assert.equal(s.summary, 'Compare inventory across warehouses.');
  assert.deepEqual(s.businessTopics, [topic.documentId]);
  assert.deepEqual(s.searchKeywords, ['Stock ageing', '庫存積壓']);
  pending = await call(`/gallery/submissions/${s.id}/submit`, { method: 'POST', body: { revision: s.revision }, key: 'submit-2' });
  for (const renderUrl of ['', 'javascript:alert(1)', `${origin}/api/gallery/works/fake/preview`, 'https://cms.example/gallery/works/fake/preview', 'https://files.example/cover.png']) {
    await call(`/admin/gallery/submissions/${s.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'approved', reason: '', renderUrl }, key: 'invalid-render-link', status: 422 });
  }
  assert.equal((await call(`/gallery/submissions/${s.id}`)).reviewStatus, 'pending');
  let failPublish = true;
  app.documents.use(async (context, next) => {
    const result = await next();
    if (failPublish && context.uid === 'api::template.template' && context.action === 'create') throw Object.assign(new Error('Simulated publication failure'), { status: 502, expose: true });
    return result;
  });
  await call(`/admin/gallery/submissions/${s.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'approved', reason: '', renderUrl: 'https://render.example.com/view/test-dashboard' }, key: 'approve', status: 502 });
  assert.equal((await call(`/gallery/submissions/${s.id}`)).revision, pending.revision);
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).works.length, 0);
  assert.equal(await app.db.query('api::gallery-notification.gallery-notification').count({ where: { submissionKey: s.id } }), 1, 'failed approval adds no new notification');
  failPublish = false;
  let approved = await call(`/admin/gallery/submissions/${s.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'approved', reason: '', renderUrl: 'https://render.example.com/view/test-dashboard' }, key: 'approve' });
  const notifier = app.service('api::gallery.notifications');
  const mailRows = app.db.query('api::gallery-notification.gallery-notification');
  assert.equal(approved.emailNotification.status, 'pending');
  const messages = [];
  notifier.setTransportForTests({ async sendMail(message) { messages.push(message); return { accepted: [message.to] }; } });
  app.config.set('gallery.mail', { enabled: true, host: 'smtp.test', port: 465, secure: true, user: 'mailer', pass: 'test-only', from: 'Gallery <gallery@example.test>', intervalMs: 3600000, maxAttempts: 8 });
  const otherWorker = require('../src/api/gallery/services/notifications')({ strapi: app });
  otherWorker.setTransportForTests({ async sendMail(message) { messages.push(message); return { accepted: [message.to] }; } });
  const claimedJob = await mailRows.findOne({ where: { eventKey: approved.emailNotification.id } });
  await Promise.all([notifier.deliver(claimedJob), otherWorker.deliver(claimedJob)]);
  await otherWorker.stop();
  await notifier.drain();
  const sent = await call(`/gallery/submissions/${approved.id}`);
  assert.equal(sent.emailNotification.status, 'sent');
  assert.equal((await call(`/gallery/submissions/${approved.id}/notifications`)).status, 'sent');
  await call(`/gallery/submissions/${approved.id}/notifications`, { user: 'other', status: 404 });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, 'creator@example.test');
  assert.ok(messages[0].text.includes('https://gallery.example.test/templates/'));
  assert.ok(!JSON.stringify(sent).includes('creator@example.test'), 'email addresses never appear in submission DTOs');
  await call(`/admin/gallery/submissions/${approved.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: pending.revision, action: 'approved', reason: '', renderUrl: 'https://render.example.com/view/test-dashboard' }, key: 'approve' });
  await notifier.drain();
  assert.equal(messages.length, 1, 'idempotent review replay cannot enqueue a second notification');
  assert.equal(approved.reviewStatus, 'approved'); assert.equal(approved.publicationStatus, 'published');
  assert.equal((await fetch(`${origin}${privatePath.pathname}`)).status, 200);
  const portfolio = await call('/gallery/creators/test-creator', { user: null });
  assert.equal(portfolio.works.length, 1); assert.ok(portfolio.works[0].documentId);
  for (const field of ['goals', 'country', 'contactUrl', 'revision', 'owner']) assert.equal(field in portfolio.profile, false, field);
  const originalDocument = portfolio.works[0].documentId;
  const { accessKey: cmsToken } = await app.service('admin::api-token').create({ name: 'Gallery metadata test', type: 'read-only' });
  const metadataQuery = new URLSearchParams({
    'filters[template_status][$eq]': 'public',
    'filters[business_topics][aliases][tag][$eq]': '庫存庫齡',
    'filters[metrics][code][$eq]': 'inventory-turnover',
    'filters[industry][$eq]': draft.industry,
    'filters[scenario][$eq]': draft.scenario,
    'filters[industries][code][$eq]': 'manufacturing',
    'filters[departments][code][$eq]': 'supply-chain',
    'filters[chart_types][code][$eq]': 'heatmap',
    'filters[analysis_methods][code][$eq]': 'abc-analysis',
    'filters[business_questions][question][$containsi]': 'aged stock',
    'filters[search_keywords][tag][$containsi]': 'stock ageing',
    'populate[business_topics][populate][0]': 'translations',
    'populate[metrics]': 'true',
    'populate[industries]': 'true',
    'populate[departments]': 'true',
    'populate[chart_types]': 'true',
    'populate[analysis_methods]': 'true',
    'populate[business_questions]': 'true',
    'populate[search_keywords]': 'true',
  });
  const [publishedDocument] = await call(`/templates?${metadataQuery}`, { user: cmsToken });
  assert.equal(publishedDocument.documentId, originalDocument);
  assert.equal(publishedDocument.summary, s.summary);
  assert.equal(publishedDocument.business_topics[0].documentId, topic.documentId);
  assert.equal(publishedDocument.business_topics[0].translations[0].label, '庫存帳齡分析');
  assert.equal(publishedDocument.metrics[0].documentId, metric.documentId);
  assert.equal(publishedDocument.industry, draft.industry);
  assert.equal(publishedDocument.scenario, draft.scenario);
  assert.equal(publishedDocument.industries[0].documentId, industry.documentId);
  assert.equal(publishedDocument.departments[0].documentId, department.documentId);
  assert.equal(publishedDocument.chart_types[0].documentId, chart.documentId);
  assert.equal(publishedDocument.analysis_methods[0].documentId, method.documentId);
  assert.equal(publishedDocument.business_questions[0].question, businessQuestion);
  assert.deepEqual(publishedDocument.search_keywords.map(item => item.tag), ['Stock ageing', '庫存積壓']);
  assert.equal((await call(`/chart-types/${chart.documentId}`, { user: cmsToken })).code, 'heatmap');
  assert.equal((await call(`/analysis-methods/${method.documentId}`, { user: cmsToken })).code, 'abc-analysis');
  const topicDetail = await call(`/business-topics/${topic.documentId}?populate=*`, { user: cmsToken });
  assert.equal(topicDetail.name, topic.name);
  assert.equal(topicDetail.parent.documentId, parentTopic.documentId);
  assert.equal(topicDetail.industries[0].documentId, industry.documentId);
  assert.equal(topicDetail.departments[0].documentId, department.documentId);
  assert.equal((await call(`/industries/${industry.documentId}?populate=translations`, { user: cmsToken })).translations[0].label, '製造業');
  assert.equal((await call(`/departments/${department.documentId}`, { user: cmsToken })).code, 'supply-chain');
  assert.equal((await call(`/metrics/${metric.documentId}`, { user: cmsToken })).name, metric.name);
  const topicSearch = (query, options = {}) => call(`/business-topics/search?${new URLSearchParams({ q: query, ...options })}`, { user: cmsToken });
  const childrenQuery = new URLSearchParams({ 'filters[parent][documentId][$eq]': parentTopic.documentId });
  const children = await call(`/business-topics?${childrenQuery}`, { user: cmsToken });
  assert.deepEqual(new Set(children.map(child => child.documentId)), new Set([topic.documentId, replacementTopic.documentId]));
  const parentResults = await topicSearch('庫存管理');
  assert.deepEqual(parentResults.topics.results.map(item => item.documentId), [parentTopic.documentId]);
  assert.deepEqual(new Set(parentResults.metrics.results.map(item => item.documentId)),
    new Set([topicMetric.documentId, siblingMetric.documentId, parentMetric.documentId]));
  assert.equal(parentResults.metrics.pagination.total, 3);
  assert.equal(parentResults.metrics.results.length, 3);
  assert.deepEqual(parentResults.templates.results.map(item => item.documentId), [originalDocument]);
  for (const query of ['Inventory Aging', '庫存庫齡', '庫存帳齡分析', 'inventory-aging', '存貨帳齡', '入庫日期分組', '재고 노후화']) {
    const results = await topicSearch(query);
    assert.deepEqual(results.topics.results.map(item => item.documentId), [topic.documentId]);
    assert.deepEqual(results.metrics.results.map(item => item.documentId), [topicMetric.documentId]);
    assert.deepEqual(results.templates.results.map(item => item.documentId), [originalDocument]);
    assert.equal(results.metrics.results[0].formula, 'aged_stock / total_stock');
    assert.equal(results.templates.results[0].slug, publishedDocument.slug);
  }
  const localizedTopic = (await topicSearch('Inventory Aging', { locale: 'zh-Hant-HK' })).topics.results[0];
  assert.equal(localizedTopic.documentId, topic.documentId);
  assert.equal(localizedTopic.name, topic.name);
  assert.equal(localizedTopic.translations[0].aliases[0].tag, '存貨帳齡');
  assert.deepEqual(localizedTopic.breadcrumbs, [
    { documentId: parentTopic.documentId, code: parentTopic.code, name: '庫存管理' },
    { documentId: topic.documentId, code: topic.code, name: '庫存帳齡分析' },
  ]);
  assert.deepEqual(localizedTopic.display, {
    name: '庫存帳齡分析', language: 'zh-TW',
    definition: '依入庫日期分組觀察存貨', definitionLanguage: 'zh-TW',
  });
  const simplified = (await topicSearch('存貨帳齡', { locale: 'zh-CN' })).topics.results[0].display;
  assert.equal(simplified.name, '库存账龄分析');
  assert.equal(simplified.definitionLanguage, 'en-US');
  const fallback = (await topicSearch('Inventory Aging', { locale: 'ja-JP' })).topics.results[0].display;
  assert.equal(fallback.name, 'Inventory Aging');
  assert.equal(fallback.language, 'en-US');
  await call('/business-topics/search?q=inventory&locale=%21', { user: cmsToken, status: 400 });
  const noTopicMatch = await topicSearch('nonexistent-topic');
  assert.equal(noTopicMatch.topics.pagination.total, 0);
  assert.deepEqual(noTopicMatch.metrics.results, []);
  assert.deepEqual(noTopicMatch.templates.results, []);
  const metricDetail = await call(`/metrics/${topicMetric.documentId}?populate=*`, { user: cmsToken });
  assert.equal(metricDetail.requiredFields[0].name, 'aged_stock');
  assert.equal(metricDetail.businessQuestions[0].question, 'What share of stock is past its target age?');
  assert.equal(metricDetail.sources[0].title, 'Inventory operations handbook');
  assert.equal(metricDetail.industries[0].documentId, industry.documentId);
  assert.equal(metricDetail.departments[0].documentId, department.documentId);
  assert.equal(publishedDocument.description, '改进后的简介\n第二行 {不要执行}');
  assert.equal(publishedDocument.source, 'Competition');
  assert.equal(publishedDocument.template_link, 'https://render.example.com/view/test-dashboard');
  await call(`/admin/gallery/works/${approved.workId}/render-link`, { method: 'PATCH', body: { revision: approved.revision, submissionId: approved.id, renderUrl: 'https://render.example.com/view/replaced' }, status: 403 });
  await call(`/admin/gallery/works/${approved.workId}/render-link`, { user: 'reviewer', method: 'PATCH', body: { revision: approved.revision, submissionId: 'historical-version', renderUrl: 'https://render.example.com/view/replaced' }, status: 409 });
  const { encodeLegacyDescription, repairGalleryTemplateMetadata } = require('../scripts/repair-gallery-template-metadata');
  // Both published and draft rows used the old entity encoding. A subsequent
  // manual draft edit must survive while the published original is recovered.
  await app.documents('api::template.template').update({ documentId: originalDocument, data: { source: 'Translation', description: encodeLegacyDescription(publishedDocument.description) }, status: 'published' });
  await app.documents('api::template.template').update({ documentId: originalDocument, data: { description: '人工修改的草稿' } });
  const dryRun = await repairGalleryTemplateMetadata(app);
  assert.equal(dryRun.applied, false);
  assert.equal(dryRun.changedRecords, 2);
  const repair = await repairGalleryTemplateMetadata(app, { apply: true });
  assert.equal(repair.changedRecords, 2);
  const repairedPublic = await app.documents('api::template.template').findOne({ documentId: originalDocument, status: 'published' });
  const preservedDraft = await app.documents('api::template.template').findOne({ documentId: originalDocument, status: 'draft' });
  assert.equal(repairedPublic.description, publishedDocument.description);
  assert.equal(repairedPublic.source, 'Competition');
  assert.equal(preservedDraft.description, '人工修改的草稿');
  assert.equal(preservedDraft.source, 'Competition');
  assert.equal((await repairGalleryTemplateMetadata(app)).changedRecords, 0);
  // Simulate a legacy publication containing the old CMS image preview URL.
  await app.documents('api::template.template').update({ documentId: originalDocument, data: { template_link: `${origin}/api/gallery/works/${approved.workId}/preview` }, status: 'published' });
  assert.equal((await call(`/admin/gallery/submissions/${approved.id}`, { user: 'reviewer' })).renderUrl, '');
  approved = await call(`/admin/gallery/works/${approved.workId}/render-link`, { user: 'reviewer', method: 'PATCH', body: { revision: approved.revision, submissionId: approved.id, renderUrl: 'https://render.example.com/view/repaired-legacy' } });
  assert.equal(approved.publicationStatus, 'published');
  assert.equal(approved.renderUrl, 'https://render.example.com/view/repaired-legacy');
  const revisionDraft = await call(`/gallery/works/${approved.workId}/revisions`, { method: 'POST' });
  assert.equal(revisionDraft.summary, publishedDocument.summary);
  assert.deepEqual(revisionDraft.businessTopics, [topic.documentId]);
  assert.deepEqual(revisionDraft.industries, classification.industries);
  assert.deepEqual(revisionDraft.departments, classification.departments);
  assert.deepEqual(revisionDraft.businessQuestions, [businessQuestion]);
  assert.deepEqual(revisionDraft.analysisMethods, [method.documentId]);
  assert.equal(revisionDraft.renderUrl, '');
  assert.equal((await call(`/gallery/works/${approved.workId}/revisions`, { method: 'POST' })).id, revisionDraft.id);
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).works.length, 1);
  let delisted = await call(`/admin/gallery/works/${approved.workId}/unpublish`, { user: 'reviewer', method: 'POST', body: { revision: approved.revision, reason: 'Checking' } });
  const afterDelisting = await topicSearch('庫存庫齡');
  assert.deepEqual(afterDelisting.templates.results, []);
  assert.deepEqual(afterDelisting.metrics.results.map(item => item.documentId), [topicMetric.documentId]);
  assert.equal(delisted.publicationStatus, 'delisted');
  assert.equal((await fetch(`${origin}${privatePath.pathname}`)).status, 404);
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).works.length, 0);
  await app.documents('api::template.template').update({ documentId: originalDocument, data: { template_link: `${origin}/api/gallery/works/${approved.workId}/preview` } });
  await call(`/admin/gallery/works/${approved.workId}/republish`, { user: 'reviewer', method: 'POST', body: { revision: delisted.revision, reason: 'Must reject old screenshot preview' }, status: 422 });
  assert.equal((await call(`/gallery/submissions/${approved.id}`)).revision, delisted.revision);
  delisted = await call(`/admin/gallery/works/${approved.workId}/render-link`, { user: 'reviewer', method: 'PATCH', body: { revision: delisted.revision, submissionId: approved.id, renderUrl: 'https://render.example.com/view/corrected' } });
  assert.equal(delisted.publicationStatus, 'delisted');
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).works.length, 0);
  const restored = await call(`/admin/gallery/works/${approved.workId}/republish`, { user: 'reviewer', method: 'POST', body: { revision: delisted.revision, reason: 'Verified' } });
  assert.equal(restored.publicationStatus, 'published');
  assert.equal(restored.renderUrl, 'https://render.example.com/view/corrected');
  assert.equal((await call('/gallery/creators/test-creator', { user: null })).works[0].documentId, originalDocument);
  // Publishing a new version replaces the same Template document rather than duplicating works.
  await app.documents('api::template.template').update({ documentId: originalDocument, status: 'published', data: {
    summary: 'Editorial summary', business_topics: { set: [replacementTopic.documentId] },
    business_questions: [{ question: 'Which product lines have excess stock?' }],
  } });
  let updated = await call(`/gallery/submissions/${revisionDraft.id}`, { method: 'PATCH', body: {
    ...draft, title: 'Version two', revision: revisionDraft.revision,
    summary: revisionDraft.summary, businessTopics: revisionDraft.businessTopics,
    businessQuestions: revisionDraft.businessQuestions,
  } });
  updated = await call(`/gallery/submissions/${updated.id}/submit`, { method: 'POST', body: { revision: updated.revision }, key: 'submit-version-two' });
  updated = await call(`/admin/gallery/submissions/${updated.id}/review`, { user: 'reviewer', method: 'POST', body: {
    revision: updated.revision, action: 'approved', reason: '', renderUrl: 'https://render.example.com/view/test-dashboard', metrics: [],
    searchKeywords: [],
  }, key: 'approve-version-two' });
  assert.equal(updated.summary, 'Editorial summary');
  assert.deepEqual(updated.businessTopics, [replacementTopic.documentId]);
  assert.deepEqual(updated.metrics, []);
  assert.deepEqual(updated.businessQuestions, ['Which product lines have excess stock?']);
  assert.deepEqual(updated.searchKeywords, []);
  assert.deepEqual(updated.chartTypes, [chart.documentId]);
  const newest = await call('/gallery/creators/test-creator', { user: null });
  const oldApproved = await call(`/admin/gallery/submissions/${approved.id}`, { user: 'reviewer' });
  assert.equal(oldApproved.isCurrentVersion, false);
  assert.equal(newest.works.length, 1); assert.equal(newest.works[0].title, 'Version two'); assert.equal(newest.works[0].documentId, originalDocument);
  const combinedHistory = await call(`/gallery/submissions/${updated.id}/versions?limit=100`);
  assert.ok(combinedHistory.items.some(v => v.submissionId === approved.id));
  assert.ok(combinedHistory.items.some(v => v.submissionId === updated.id));
  const approvedSnapshot = combinedHistory.items.find(v => v.action === 'review_approved' && v.submissionId === approved.id);
  const approvedHistoryDetail = await call(`/admin/gallery/submissions/${updated.id}/versions/${encodeURIComponent(approvedSnapshot.id)}`, { user: 'reviewer' });
  assert.equal(approvedHistoryDetail.snapshot.renderUrl, 'https://render.example.com/view/test-dashboard');
  assert.equal(approvedHistoryDetail.snapshot.summary, publishedDocument.summary);
  assert.deepEqual(approvedHistoryDetail.snapshot.metrics, [metric.documentId]);
  assert.deepEqual(approvedHistoryDetail.snapshot.businessQuestions, [businessQuestion]);
  assert.deepEqual(approvedHistoryDetail.snapshot.searchKeywords, ['Stock ageing', '庫存積壓']);
  const currentTitle = (await call(`/gallery/submissions/${updated.id}`)).title;
  assert.equal(currentTitle, 'Version two', 'reading an old snapshot must not restore it or alter publication');
  // Existing drafts gain one baseline without overwriting snapshots or fabricating earlier versions.
  const baselineDraft = await call('/gallery/submissions', { method: 'POST', body: draft, key: 'baseline-draft', status: 201 });
  await versionRows.deleteMany({ where: { submissionKey: baselineDraft.id } });
  await app.service('api::gallery.versions').initialize();
  await app.service('api::gallery.versions').initialize();
  assert.equal((await call(`/gallery/submissions/${baselineDraft.id}/versions`)).pagination.total, 1);
  assert.equal((await call(`/gallery/submissions/${baselineDraft.id}/versions`)).items[0].action, 'baseline');
  await call(`/gallery/submissions/${baselineDraft.id}/versions/${encodeURIComponent(firstVersionKey)}`, { status: 404 });
  const abandonedRevision = await call(`/gallery/works/${approved.workId}/revisions`, { method: 'POST' });
  await call(`/gallery/submissions/${abandonedRevision.id}`, { method: 'DELETE', body: { revision: abandonedRevision.revision }, status: 204 });
  const keptHistory = await call(`/gallery/submissions/${updated.id}/versions?limit=100`);
  const deletedSnapshot = keptHistory.items.find(v => v.submissionId === abandonedRevision.id && v.action === 'deleted');
  assert.ok(deletedSnapshot, 'deleting a revision draft must preserve its work history');
  await call(`/gallery/submissions/${updated.id}/versions/${encodeURIComponent(deletedSnapshot.id)}`);
  const baselineUpload = new FormData(); baselineUpload.append('kind', 'cover'); baselineUpload.append('revision', String(baselineDraft.revision)); baselineUpload.append('file', new Blob([png]), 'baseline.png');
  const baselineAttached = await call(`/gallery/submissions/${baselineDraft.id}/assets`, { method: 'POST', body: baselineUpload, key: 'baseline-cover' });
  const baselineRemoved = await call(`/gallery/submissions/${baselineDraft.id}/assets/${baselineAttached.assets[0].id}`, { method: 'DELETE', body: { revision: baselineAttached.revision } });
  assert.equal(baselineRemoved.assets.length, 0);
  const retainedAttachment = await call(`/gallery/submissions/${baselineDraft.id}/versions/${encodeURIComponent(`${baselineDraft.id}:${baselineAttached.revision}`)}`);
  assert.equal(retainedAttachment.snapshot.assets.length, 1);
  assert.equal((await fetch(retainedAttachment.snapshot.assets[0].url)).status, 200);
  const versionService = app.service('api::gallery.versions');
  const originalRecord = versionService.record;
  const beforeFailedSave = await call(`/gallery/submissions/${baselineDraft.id}`);
  versionService.record = async (row, action, actor) => { if (action === 'saved') throw new Error('test snapshot write failure'); return originalRecord(row, action, actor); };
  try {
    await call(`/gallery/submissions/${baselineDraft.id}`, { method: 'PATCH', body: { ...draft, title: 'Must roll back', revision: beforeFailedSave.revision }, status: 500 });
  } finally { versionService.record = originalRecord; }
  assert.equal((await call(`/gallery/submissions/${baselineDraft.id}`)).revision, beforeFailedSave.revision);
  assert.equal((await call(`/gallery/submissions/${baselineDraft.id}`)).title, beforeFailedSave.title);
  const paged = await call(`/gallery/submissions/${updated.id}/versions?limit=2&page=2`);
  assert.equal(paged.items.length, 2);
  const firstPage = await call(`/gallery/submissions/${updated.id}/versions?limit=2&page=1`);
  assert.ok(!paged.items.some(v => firstPage.items.some(first => first.id === v.id)));
  await call(`/gallery/submissions/${updated.id}/versions?limit=0`, { status: 422 });
  await call('/gallery-submission-versions', { user: null, status: 404 });
  let disposable = await call('/gallery/submissions', { method: 'POST', body: draft, key: 'disposable', status: 201 });
  const race = await Promise.all([1, 2].map(i => fetch(`${origin}/api/gallery/submissions/${disposable.id}`, { method: 'PATCH', headers: { Authorization: 'Bearer creator', 'Content-Type': 'application/json' }, body: JSON.stringify({ ...draft, revision: disposable.revision, title: `Concurrent ${i}` }) })));
  assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
  assert.equal(await versionRows.count({ where: { submissionKey: disposable.id } }), 2, 'only the successful concurrent write creates a snapshot');
  disposable = await call(`/gallery/submissions/${disposable.id}`);
  disposable = await call(`/gallery/submissions/${disposable.id}/assets/${cover.id}`, { method: 'DELETE', body: { revision: disposable.revision }, status: 404 }) || disposable;
  await call(`/gallery/submissions/${disposable.id}`, { method: 'DELETE', body: { revision: disposable.revision }, status: 204 });
  await call(`/gallery/submissions/${disposable.id}`, { status: 404 });
  assert.ok((await call('/admin/gallery/submissions', { user: 'reviewer' })).items.length >= 2);
  await mailRows.updateMany({ where: { eventKey: (await notifier.latest(updated.id)).id }, data: { state: 'sending', leaseToken: 'dead-worker', leaseUntil: new Date(Date.now() - 1000) } });
  notifier.setTransportForTests({ async sendMail() { throw new Error('SMTP secret detail must never leak'); } });
  await notifier.drain();
  const failedEmail = await call(`/gallery/submissions/${updated.id}`);
  assert.equal(failedEmail.emailNotification.status, 'failed');
  assert.equal(failedEmail.reviewStatus, 'approved', 'email failure does not undo a successful review');
  assert.ok(!JSON.stringify(failedEmail).includes('SMTP secret'));
  await call(`/admin/gallery/submissions/${updated.id}/notifications/retry`, { method: 'POST', status: 403 });
  await call(`/admin/gallery/submissions/${updated.id}/notifications/retry`, { user: 'reviewer', method: 'POST' });
  await notifier.syncContact('creator', { email: 'unverified@example.test', emailVerified: false });
  await notifier.drain();
  assert.equal((await call(`/admin/gallery/submissions/${updated.id}`, { user: 'reviewer' })).emailNotification.status, 'blocked');
  await notifier.syncContact('creator', { email: 'creator@example.test', emailVerified: true });
  notifier.setTransportForTests({ async sendMail(message) { messages.push(message); return { accepted: [message.to] }; } });
  await notifier.drain();
  assert.equal((await call(`/admin/gallery/submissions/${updated.id}`, { user: 'reviewer' })).emailNotification.status, 'sent');
  await call(`/admin/gallery/submissions/${updated.id}/notifications/retry`, { user: 'reviewer', method: 'POST', status: 409 });
  assert.equal(await mailRows.count({ where: { state: 'sending' } }), 0);
  // Authors can submit an online work without uploading a template file.
  await call('/gallery/submissions', { method: 'POST', body: { ...draft, submissionType: 'unsupported' }, key: 'bad-method', status: 422 });
  let online = await call('/gallery/submissions', { method: 'POST', body: { ...draft, title: 'Online only', submissionType: 'link', submittedRenderUrl: 'not finished' }, key: 'online-create', status: 201 });
  assert.equal(online.submissionType, 'link');
  assert.equal(online.submittedRenderUrl, 'not finished', 'incomplete rendering URLs may be saved as drafts');
  const onlineUpload = (kind, name, bytes, revision) => {
    const form = new FormData(); form.append('kind', kind); form.append('revision', String(revision)); form.append('file', new Blob([bytes]), name); return form;
  };
  online = await call(`/gallery/submissions/${online.id}/assets`, { method: 'POST', body: onlineUpload('cover', 'online-cover.png', png, online.revision), key: 'online-cover' });
  const beforeRejectedFile = online.revision;
  await call(`/gallery/submissions/${online.id}/assets`, { method: 'POST', body: onlineUpload('template', 'online.mbi', Buffer.from('not-a-template'), online.revision), key: 'online-file-rejected', status: 422 });
  assert.equal((await call(`/gallery/submissions/${online.id}`)).revision, beforeRejectedFile);
  for (const [index, url] of ['', 'javascript:alert(1)', 'http://localhost:1337/view', 'https://render.example.com/template.mfvs', 'https://cms.example/api/gallery/works/test/preview'].entries()) {
    online = await call(`/gallery/submissions/${online.id}`, { method: 'PATCH', body: { ...draft, title: 'Online only', submissionType: 'link', submittedRenderUrl: url, revision: online.revision } });
    await call(`/gallery/submissions/${online.id}/submit`, { method: 'POST', body: { revision: online.revision }, key: `invalid-link-${index}`, status: 422 });
  }
  const onlineUrl = 'https://render.example.com/view/author-online';
  online = await call(`/gallery/submissions/${online.id}`, { method: 'PATCH', body: { ...draft, title: 'Online only', submissionType: 'link', submittedRenderUrl: onlineUrl, renderUrl: 'https://unreviewed.example.com/view', revision: online.revision } });
  assert.equal(online.renderUrl, '', 'authors cannot set the reviewer-controlled published URL');
  // Older clients that omit the new fields must not accidentally change the submission method.
  online = await call(`/gallery/submissions/${online.id}`, { method: 'PATCH', body: { ...draft, title: 'Online only', revision: online.revision } });
  assert.equal(online.submissionType, 'link'); assert.equal(online.submittedRenderUrl, onlineUrl);
  online = await call(`/gallery/submissions/${online.id}/submit`, { method: 'POST', body: { revision: online.revision }, key: 'online-submit' });
  assert.equal(online.reviewStatus, 'pending');
  assert.equal(online.assets.some(a => a.kind === 'template'), false);
  await call(`/gallery/submissions/${online.id}`, { user: 'other', status: 404 });
  await call(`/admin/gallery/submissions/${online.id}/review`, { method: 'POST', body: { revision: online.revision, action: 'approved' }, key: 'online-unauthorized', status: 403 });
  const onlinePendingRevision = online.revision;
  online = await call(`/admin/gallery/submissions/${online.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: online.revision, action: 'approved' }, key: 'online-approve' });
  assert.equal(online.renderUrl, onlineUrl, 'approval can use the author URL without typing it again');
  assert.equal((await call(`/admin/gallery/submissions/${online.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: onlinePendingRevision, action: 'approved' }, key: 'online-approve' })).revision, online.revision);
  const onlineWork = (await call('/gallery/creators/test-creator', { user: null })).works.find(w => w.id === online.workId);
  const onlineTemplate = await app.documents('api::template.template').findOne({ documentId: onlineWork.documentId, status: 'published', populate: ['templateFile'] });
  assert.equal(onlineTemplate.template_link, onlineUrl); assert.equal(onlineTemplate.download_link, '#'); assert.equal(onlineTemplate.templateFile, null);
  const onlineHistory = await call(`/gallery/submissions/${online.id}/versions`);
  const onlineSnapshot = await call(`/gallery/submissions/${online.id}/versions/${encodeURIComponent(onlineHistory.items[0].id)}`);
  assert.equal(onlineSnapshot.snapshot.submissionType, 'link'); assert.equal(onlineSnapshot.snapshot.submittedRenderUrl, onlineUrl);
  let onlineRevision = await call(`/gallery/works/${online.workId}/revisions`, { method: 'POST' });
  assert.equal(onlineRevision.submissionType, 'link'); assert.equal(onlineRevision.submittedRenderUrl, onlineUrl); assert.equal(onlineRevision.renderUrl, '');
  onlineRevision = await call(`/gallery/submissions/${onlineRevision.id}`, { method: 'PATCH', body: { ...draft, submissionType: 'file', submittedRenderUrl: onlineUrl, revision: onlineRevision.revision } });
  await call(`/gallery/submissions/${onlineRevision.id}/submit`, { method: 'POST', body: { revision: onlineRevision.revision }, key: 'online-needs-file', status: 422 });
  // Converting a published file work into a link removes its public download, while retaining version files privately.
  let converted = await call(`/gallery/works/${approved.workId}/revisions`, { method: 'POST' });
  const oldTemplateAsset = converted.assets.find(a => a.kind === 'template');
  converted = await call(`/gallery/submissions/${converted.id}`, { method: 'PATCH', body: { ...draft, submissionType: 'link', submittedRenderUrl: onlineUrl, revision: converted.revision } });
  converted = await call(`/gallery/submissions/${converted.id}/submit`, { method: 'POST', body: { revision: converted.revision }, key: 'converted-submit' });
  converted = await call(`/admin/gallery/submissions/${converted.id}/review`, { user: 'reviewer', method: 'POST', body: { revision: converted.revision, action: 'approved', renderUrl: 'https://render.example.com/view/reviewer-corrected' }, key: 'converted-approve' });
  assert.equal(converted.renderUrl, 'https://render.example.com/view/reviewer-corrected');
  assert.equal(converted.submittedRenderUrl, onlineUrl, 'reviewer corrections must preserve the author input');
  const convertedTemplate = await app.documents('api::template.template').findOne({ documentId: originalDocument, status: 'published', populate: ['templateFile'] });
  assert.equal(convertedTemplate.download_link, '#'); assert.equal(convertedTemplate.templateFile, null);
  assert.equal((await fetch(`${origin}${new URL(oldTemplateAsset.url).pathname}`)).status, 404);
  const oldVersionFiles = await call(`/gallery/submissions/${converted.id}/versions/${encodeURIComponent(firstVersionKey.split(':')[0] + ':' + savedRevision)}`);
  // The older cover snapshot remains available to its owner; full file snapshots are retained as well.
  assert.ok(oldVersionFiles.snapshot.assets.length > 0);
  assert.equal((await fetch((await call(`/gallery/submissions/${converted.id}`)).assets.find(a => a.kind === 'template').url)).status, 200);
  if (remote) {
    const persistedAsset = await app.db.query('api::gallery-asset.gallery-asset').findOne({ where: { key: cover.id } });
    assert.equal(persistedAsset.payload.storage.provider, 's3');
    assert.equal(fs.existsSync(path.join(dir, 'private', cover.id)), false);
    assert.ok(!JSON.stringify(await call(`/gallery/submissions/${s.id}`)).includes('gallery-private-test'), 'client DTOs must not expose bucket locations');
    const objectCount = remote.objects.size;
    const current = await call(`/gallery/submissions/${baselineDraft.id}`);
    const assetRepository = app.db.query('api::gallery-asset.gallery-asset');
    const originalCreate = assetRepository.create;
    assetRepository.create = async () => { throw new Error('Simulated database failure after S3 upload'); };
    try {
      await call(`/gallery/submissions/${baselineDraft.id}/assets`, { method: 'POST', body: onlineUpload('cover', 'rollback.png', png, current.revision), key: 's3-rollback', status: 500 });
    } finally { assetRepository.create = originalCreate; }
    assert.equal(remote.objects.size, objectCount, 'database rollback must await S3 object cleanup');
    assert.equal((await call(`/gallery/submissions/${baselineDraft.id}`)).revision, current.revision);
  }
  // Generic CRUD endpoints for all private models must not exist.
  for (const name of ['profiles', 'submissions', 'assets', 'operations', 'works', 'contacts', 'notifications', 'creators', 'badges']) await call(`/gallery-${name}`, { user: null, status: 404 });
});
