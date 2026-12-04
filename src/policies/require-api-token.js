'use strict';

module.exports = ctx => ctx.state.auth?.strategy?.name === 'api-token';
