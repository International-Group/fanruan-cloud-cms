'use strict';

function parseLocale(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 35) return null;
  try {
    return new Intl.Locale(value.trim());
  } catch {
    return null;
  }
}

function localizedDisplay(topic, locale) {
  const script = locale.maximize().script;
  const translations = topic.translations
    .map(translation => ({ translation, locale: parseLocale(translation.language) }))
    .filter(entry => entry.locale);
  const exact = translations.find(entry => entry.locale.baseName === locale.baseName);
  const compatible = translations.filter(entry =>
    entry.locale.language === locale.language && entry.locale.maximize().script === script
  );
  const selected = exact ?? compatible.find(entry => !entry.locale.region) ?? compatible[0];
  const translatedDefinition = selected?.translation.definition;
  const defaultLanguage = parseLocale(topic.defaultLanguage)?.baseName ?? null;

  return {
    name: selected?.translation.label || topic.name,
    language: selected?.locale.baseName ?? defaultLanguage,
    definition: translatedDefinition || topic.definition || null,
    definitionLanguage: translatedDefinition ? selected.locale.baseName : (topic.definition ? defaultLanguage : null),
  };
}

module.exports = { parseLocale, localizedDisplay };
