'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::analysis-method.analysis-method', { only: ['find', 'findOne'] });
