import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.mjs';

const database = new DatabaseSync(':memory:');
database.exec(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
const env = {
  FIREBASE_API_KEY: 'test-config',
  ALLOWED_FIREBASE_UIDS: 'owner',
  SESSIONS: {
    prepare(sql) {
      return {
        bind(...params) {
          const stmt = database.prepare(sql);
          return { first: () => stmt.get(...params), run: () => stmt.run(...params) };
        },
      };
    },
    batch(statements) { return statements.map(statement => statement.run()); },
  },
};

let upstreamRequests = 0;
let assetRequests = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  if (new URL(input).hostname === 'auth.example.test') {
    assert.equal(new URL(input).pathname, '/aab/page.css');
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, 'manual');
    assetRequests++;
    return new Response('body { color: black; }', { headers: { 'Content-Type': 'text/css', 'Cache-Control': 'public, max-age=300' } });
  }
  assert.equal(new URL(input).hostname, 'identitytoolkit.googleapis.com');
  assert.equal(new URL(input).pathname, '/v1/accounts:signInWithPassword');
  assert.equal(options.method, 'POST');
  upstreamRequests++;
  const { password } = JSON.parse(options.body);
  if (password === 'incorrect') return Response.json({ error: { message: 'INVALID_LOGIN_CREDENTIALS' } }, { status: 400 });
  return Response.json({ idToken: 'test-token', localId: password === 'different-user' ? 'visitor' : 'owner' });
};

const host = 'https://auth.example.test';
const call = (path, options = {}) => worker.fetch(new Request(host + path, options), env);
const post = (path, { password = 'correct-password', cookie, origin = host } = {}) =>
  call(path, {
    method: 'POST',
    headers: { Origin: origin, ...(cookie && { Cookie: cookie }) },
    body: new URLSearchParams({ email: 'owner@example.test', password }),
  });
try {
  const anonymous = await call('/');
  assert.equal(anonymous.status, 303);
  assert.equal(anonymous.headers.get('Location'), '/__auth/login');
  const login = await call('/__auth/login');
  assert.match(await login.text(), /Welcome Back!/);
  assert.match(login.headers.get('Content-Security-Policy'), /form-action 'self'/);
  const script = await (await call('/__auth/login.js')).text();
  assert.doesNotThrow(() => new Function(script));
  assert.equal((await call('/api/session')).status, 401);
  assert.equal((await call('/aab/')).status, 303);
  assert.equal((await post('/__auth/login', { origin: 'https://other.example.test' })).status, 403);
  assert.equal(upstreamRequests, 0);
  assert.equal((await post('/__auth/login', { password: 'incorrect' })).status, 401);
  assert.equal((await post('/__auth/login', { password: 'different-user' })).status, 401);
  const success = await post('/__auth/login');
  assert.equal(success.status, 303);
  const setCookie = success.headers.get('Set-Cookie');
  assert.match(setCookie, /__Host-yyk-session=[a-f0-9]{64}; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=Lax/);
  const cookie = setCookie.split(';')[0];
  assert.equal((await call('/api/session', { headers: { Cookie: cookie } })).status, 200);
  assert.match(await (await call('/', { headers: { Cookie: cookie } })).text(), /登录成功/);

  // The gateway authenticates before calling the private service binding or static origin.
  let toolCalls = 0;
  env.WORKBENCH_MODE = 'origin';
  env.WORKBENCH_HOST = 'auth.example.test';
  env.DEEPSEEK = {
    async fetch(request) {
      assert.equal(request.url, 'https://hiyyk.com/api/aab-deepseek');
      assert.equal(request.headers.get('Origin'), 'https://hiyyk.com');
      assert.equal(request.headers.has('Cookie'), false);
      assert.equal(request.headers.has('Cf-Access-Jwt-Assertion'), false);
      assert.deepEqual(await request.json(), { cells: [] });
      toolCalls++;
      return Response.json({ accepted: true });
    },
  };
  assert.equal((await call('/aab/page.css')).status, 303);
  assert.equal((await call('/api/aab-deepseek')).status, 401);
  const toolRequest = origin => call('/api/aab-deepseek', {
    method: 'POST',
    headers: {
      Cookie: cookie, Origin: origin, 'Content-Type': 'application/json',
      'Cf-Access-Jwt-Assertion': 'fixture-ignored',
    },
    body: JSON.stringify({ cells: [] }),
  });
  assert.equal((await toolRequest('https://other.example.test')).status, 403);
  assert.equal(assetRequests, 0);
  assert.equal(toolCalls, 0);
  const toolResponse = await toolRequest(host);
  assert.deepEqual(await toolResponse.json(), { accepted: true });
  assert.equal(toolCalls, 1);
  const cssResponse = await call('/aab/page.css', { headers: { Cookie: cookie } });
  assert.equal(cssResponse.status, 200);
  assert.equal(cssResponse.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(assetRequests, 1);

  const signedOut = await post('/__auth/logout', { cookie });
  assert.equal(signedOut.status, 303);
  assert.match(signedOut.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.equal((await call('/api/session', { headers: { Cookie: cookie } })).status, 401);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await post('/__auth/login', { password: 'incorrect' })).status, 401);
  }
  assert.equal((await post('/__auth/login')).status, 429);
  assert.equal(upstreamRequests, 8);
  console.log('PASS: sign-in, UID authorization, origin validation, guarded tools and assets, logout revocation, and rate limiting.');
} finally {
  globalThis.fetch = realFetch;
  database.close();
}
