'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const startContentTest = require('./helpers/content-test');

const locale = 'zh-Hant-TW';
const articles = '/api/blog-articles';

test('Blog articles retain Markdown and share reusable relations across published entries', { timeout: 60000 }, async t => {
  const { app, call } = await startContentTest(t);
  await app.plugin('i18n').service('locales').create({ code: locale, name: 'Chinese (Traditional, Taiwan)' });

  const create = (path, data, options = {}) => call(path, { method: 'POST', status: 201, data, ...options });
  const author = await create('/api/authors?status=published', { name: '帆軟編輯團隊', slug: 'fanruan-editorial' });
  const category = await create(`/api/categories?locale=${locale}&status=published`, { name: '產品攻略', slug: 'product-guides' });
  const manufacturing = await create(`/api/blog-industries?locale=${locale}`, { name: '製造行業', slug: 'manufacturing' });
  const finance = await create(`/api/blog-industries?locale=${locale}`, { name: '金融保險行業', slug: 'finance' });
  const topic = await create(`/api/blog-topics?locale=${locale}`, { name: '資料視覺化', slug: 'data-visualization' });
  const content = '## 資料分析\n\n[產品連結](https://www.fanruan.com/zh-tw)\n\n| 指標 | 數值 |\n| --- | --- |\n| 達成率 | 90% |';
  const data = {
    title: '製造與金融的報表應用',
    slug: 'reporting_use-cases',
    excerpt: '跨行業報表入門。',
    content,
    author: { connect: [author.documentId] },
    industries: { connect: [manufacturing.documentId, finance.documentId] },
    categories: { connect: [category.documentId] },
    topics: { connect: [topic.documentId] },
    displayDate: '2023-11-28',
    legacyPostId: 22772,
    seo: { metaTitle: '報表應用', metaDescription: '跨行業報表入門。' },
  };

  const first = await create(`${articles}?locale=${locale}&status=draft`, data);
  const second = await create(`${articles}?locale=${locale}&status=draft`, {
    ...data, title: '製造業報表設計', slug: 'manufacturing-reports', legacyPostId: 22950,
    industries: { connect: [manufacturing.documentId] },
  });
  assert.equal(first.slug, data.slug);
  assert.equal(first.publishedAt, null);
  assert.equal(first.legacyPostId, data.legacyPostId);

  const list = (industry, status = 'published', language = locale) => call(`${articles}?` + new URLSearchParams({
    locale: language,
    status,
    'filters[industries][slug][$eq]': industry,
    'populate[0]': 'author',
    'populate[1]': 'industries',
    'populate[2]': 'categories',
    'populate[3]': 'topics',
    'populate[4]': 'seo',
  }));
  assert.deepEqual(await list('manufacturing'), []);
  assert.equal((await list('manufacturing', 'draft')).length, 2);

  const documents = app.documents('api::blog-article.blog-article');
  await documents.publish({ documentId: first.documentId, locale });
  await documents.publish({ documentId: second.documentId, locale });
  const published = await list('manufacturing');
  assert.equal(published.length, 2);
  for (const article of published) {
    assert.equal(article.author.documentId, author.documentId);
    assert.equal(article.categories[0].documentId, category.documentId);
    assert.equal(article.topics[0].documentId, topic.documentId);
    assert.equal(article.content, content);
  }
  const [crossIndustry] = await list('finance');
  assert.equal(crossIndustry.documentId, first.documentId);
  assert.equal(crossIndustry.industries.length, 2);
  assert.equal(crossIndustry.displayDate, data.displayDate);
  assert.equal(crossIndustry.seo.metaTitle, data.seo.metaTitle);
  assert.deepEqual(await list('manufacturing', 'published', 'en'), []);

  await call(`/api/blog-industries/${manufacturing.documentId}?locale=en`, {
    method: 'PUT',
    data: { name: 'Manufacturing', slug: 'manufacturing' },
  });
  const translation = await call(`${articles}/${first.documentId}?locale=en&status=draft`, {
    method: 'PUT',
    data: {
      title: 'Reporting for manufacturing',
      slug: data.slug,
      content: '## Reporting\n\nA guide for manufacturers.',
      author: data.author,
      industries: { connect: [manufacturing.documentId] },
    },
  });
  assert.equal(translation.documentId, first.documentId);
  assert.equal(translation.legacyPostId, null);
  assert.deepEqual(await list('manufacturing', 'published', 'en'), []);
  await documents.publish({ documentId: first.documentId, locale: 'en' });
  const [english] = await list('manufacturing', 'published', 'en');
  assert.equal(english.industries[0].name, 'Manufacturing');
  assert.equal(english.author.documentId, author.documentId);
  assert.notEqual(english.content, content);
  assert.equal((await list('finance'))[0].content, content);

  const retainedTables = await app.store.get({ type: 'core', key: 'persisted_tables' });
  for (const table of ['blog_articles', 'blog_industries', 'blog_topics', 'blog_articles_author_lnk', 'blog_articles_industries_lnk', 'blog_articles_topics_lnk', 'blog_articles_categories_lnk', 'blog_articles_cmps']) {
    assert.ok(retainedTables.some(entry => (entry.name ?? entry) === table), `Missing rollback protection for ${table}`);
  }
});
