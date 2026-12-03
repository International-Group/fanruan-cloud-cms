'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::chart-type.chart-type', { only: ['find', 'findOne'] });
