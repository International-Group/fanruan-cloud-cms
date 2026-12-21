'use strict';
const { createHash } = require('node:crypto');
const { metadataRelations, metadataTextLists } = require('../utils/validation');
const { parseLocale, localizedDisplay } = require('../../business-topic/utils/localization');

const TEMPLATE = 'api::template.template';
const relations = Object.values(metadataRelations);
const relationByUid = new Map(relations.map(({ field, uid }) => [uid, field]));
const populate = {
  tags: true,
  ...Object.fromEntries(Object.values(metadataTextLists).map(({ field }) => [field, true])),
  ...Object.fromEntries(relations.map(({ field }) => [field, {
    populate: { aliases: true, translations: { populate: { aliases: true } } },
  }])),
};

const attributes = ['documentId', 'name', 'language', 'product', 'industry', 'scenario', 'free'];
const settings = {
  searchableAttributes: ['name', 'searchKeywords', 'summary', 'businessQuestions', 'taxonomy', 'tags', 'description'],
  filterableAttributes: ['language', 'product', 'industry', 'scenario', 'tags', 'free'],
  displayedAttributes: ['documentId'],
};

const values = entries => [...new Set(entries.filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))].sort();
const tags = entries => (entries || []).map(entry => entry.tag);

function taxonomyText(template) {
  const locale = parseLocale(template.language);
  return values(relations.flatMap(({ field }) => (template[field] || []).flatMap(entry => {
    const translations = entry.translations || [];
    const label = locale ? localizedDisplay({ ...entry, translations }, locale).name : entry.name;
    const localizedAliases = translations.filter(translation => {
      const translated = parseLocale(translation.language);
      return translated && locale && translated.language === locale.language &&
        translated.maximize().script === locale.maximize().script;
    }).flatMap(translation => tags(translation.aliases));
    return [label, entry.name, entry.code?.replaceAll('-', ' '), entry.abbreviation, ...tags(entry.aliases), ...localizedAliases];
  })));
}

function project(template) {
  const document = {
    ...Object.fromEntries(attributes.map(field => [field, template[field] ?? null])),
    summary: template.summary || '',
    description: (template.description || '').replace(/<[^>]+>/g, ' ').slice(0, 24000),
    tags: values(tags(template.tags)),
    searchKeywords: values(tags(template.search_keywords)),
    businessQuestions: values((template.business_questions || []).map(entry => entry.question)),
    taxonomy: taxonomyText(template),
  };
  return { ...document, fingerprint: createHash('sha256').update(JSON.stringify(document)).digest('hex') };
}

module.exports = { TEMPLATE, relationByUid, populate, settings, project };
