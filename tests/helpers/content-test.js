'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

async function startContentTest(t) {
  const source = path.resolve(__dirname, '../..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-content-test-'));
  const previousEnv = { NODE_ENV: process.env.NODE_ENV, ENV_PATH: process.env.ENV_PATH, STRAPI_TELEMETRY_DISABLED: process.env.STRAPI_TELEMETRY_DISABLED };
  let app;
  t.after(async () => {
    try {
      await app?.destroy();
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  for (const folder of ['src', 'config']) fs.cpSync(path.join(source, folder), path.join(dir, folder), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public/uploads'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'));
  fs.symlinkSync(path.join(source, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  fs.copyFileSync(path.join(source, 'package.json'), path.join(dir, 'package.json'));
  const write = (name, content) => fs.writeFileSync(path.join(dir, 'config', name), content);
  write('database.js', `module.exports=()=>({connection:{client:'sqlite',connection:{filename:${JSON.stringify(path.join(dir, 'data/content.db'))}},useNullAsDefault:true}});`);
  write('server.js', "module.exports=()=>({host:'127.0.0.1',port:0,app:{keys:['cms-content-test-key']},logger:{updates:{enabled:false}}});");
  write('admin.js', "module.exports=()=>({serveAdminPanel:false,auth:{secret:'test-admin-secret'},apiToken:{salt:'test-api-salt'},transfer:{token:{salt:'test-transfer-salt'}},secrets:{encryptionKey:'test-encryption-key'}});");
  write('plugins.js', "module.exports=()=>({cloud:{enabled:false},upload:{config:{provider:'local'}},'users-permissions':{config:{jwtSecret:'test-jwt-secret'}}});");
  write('gallery.js', "module.exports=()=>({mail:{enabled:false}});");
  process.env.NODE_ENV = 'test';
  process.env.ENV_PATH = path.join(dir, 'no-environment-file');
  process.env.STRAPI_TELEMETRY_DISABLED = 'true';

  const { createStrapi } = require('@strapi/strapi');
  app = createStrapi({ appDir: dir, distDir: dir, autoReload: false });
  assert.equal(app.config.get('database.connection.connection.filename'), path.join(dir, 'data/content.db'));
  await app.load();
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.httpServer.address().port}`;
  const { accessKey } = await app.service('admin::api-token').create({ name: 'CMS integration test', type: 'full-access' });

  async function call(url, { method = 'GET', data, form, status = 200 } = {}) {
    const headers = { Authorization: `Bearer ${accessKey}` };
    if (data) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + url, { method, headers, body: form ?? (data && JSON.stringify({ data })) });
    const payload = await response.json();
    assert.equal(response.status, status, `${method} ${url}: ${JSON.stringify(payload.error)}`);
    return payload.data ?? payload;
  }
  return { app, call };
}

module.exports = startContentTest;
