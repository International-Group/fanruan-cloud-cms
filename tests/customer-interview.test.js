'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const startContentTest = require('./helpers/content-test');

const INTERVIEWS = '/api/customer-interviews';
const INDUSTRIES = '/api/customer-interview-industries';
const TAIWAN_LOCALE = 'zh-Hant-TW';

test('Customer interviews publish localized video and industry relations independently', { timeout: 60000 }, async t => {
  const { app, call } = await startContentTest(t);
  await app.plugin('i18n').service('locales').create({ code: TAIWAN_LOCALE, name: 'Chinese (Traditional, Taiwan)' });

  const retainedTables = await app.store.get({ type: 'core', key: 'persisted_tables' });
  for (const name of ['customer_interviews', 'customer_interview_industries', 'customer_interviews_industry_lnk']) {
    assert.ok(retainedTables.includes(name), `Missing rollback protection for ${name}`);
  }

  const industry = await call(`${INDUSTRIES}?locale=en`, {
    method: 'POST', status: 201, data: { name: 'Electronics', slug: 'electronics' },
  });
  const translatedIndustry = await call(`${INDUSTRIES}/${industry.documentId}?locale=${TAIWAN_LOCALE}`, {
    method: 'PUT', data: { name: '電子電氣', slug: 'electronics' },
  });
  assert.equal(translatedIndustry.documentId, industry.documentId);

  async function uploadVideo(name) {
    const form = new FormData();
    form.append('files', new Blob([Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex')], {
      type: 'video/mp4',
    }), name);
    const [video] = await call('/api/upload', { method: 'POST', form, status: 201 });
    return video;
  }

  const englishVideo = await uploadVideo('interview-en.mp4');
  const taiwanVideo = await uploadVideo('interview-zh-tw.mp4');
  const english = {
    slug: 'acme-electronics',
    customerName: 'Acme Electronics',
    summary: 'How the electronics team brings its reporting together.',
    video: englishVideo.id,
    industry: { connect: [industry.documentId] },
  };
  const taiwan = {
    slug: 'acme-taiwan',
    customerName: '晶華電子',
    summary: '了解電子製造團隊如何整合報表。',
    video: taiwanVideo.id,
    industry: { connect: [industry.documentId] },
  };

  const draft = await call(`${INTERVIEWS}?locale=en&status=draft`, {
    method: 'POST', status: 201, data: english,
  });
  const localized = await call(`${INTERVIEWS}/${draft.documentId}?locale=${TAIWAN_LOCALE}&status=draft`, {
    method: 'PUT', data: taiwan,
  });
  assert.equal(localized.documentId, draft.documentId);

  const list = (locale, status = 'published') => call(`${INTERVIEWS}?` + new URLSearchParams({
    locale,
    status,
    'filters[industry][slug][$eq]': industry.slug,
    'populate[0]': 'video',
    'populate[1]': 'industry',
  }));
  assert.deepEqual(await list('en'), []);
  assert.deepEqual(await list(TAIWAN_LOCALE), []);

  const documents = app.documents('api::customer-interview.customer-interview');
  await documents.publish({ documentId: draft.documentId, locale: 'en' });
  assert.deepEqual(await list(TAIWAN_LOCALE), []);
  await documents.publish({ documentId: draft.documentId, locale: TAIWAN_LOCALE });

  for (const [locale, content, video, industryName] of [
    ['en', english, englishVideo, 'Electronics'],
    [TAIWAN_LOCALE, taiwan, taiwanVideo, '電子電氣'],
  ]) {
    const entries = await list(locale);
    assert.equal(entries.length, 1);
    const [entry] = entries;
    assert.equal(entry.locale, locale);
    assert.equal(entry.slug, content.slug);
    assert.equal(entry.customerName, content.customerName);
    assert.equal(entry.summary, content.summary);
    assert.equal(entry.video.id, video.id);
    assert.equal(entry.video.mime, 'video/mp4');
    assert.equal(entry.industry.name, industryName);
  }

  await call(`${INTERVIEWS}?locale=en&status=published`, {
    method: 'POST', status: 400, data: english,
  });
});
