import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { bridge } from '../tools/local-bridge.mjs';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
const text = { type: 'text', text: 'hello' };
const image = { type: 'image_url', image_url: { url: png } };

async function setup(t, invoke, timeout) {
  const server = bridge('test', invoke, timeout);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return async (model, content, token = 'test') => fetch(
    'http://127.0.0.1:' + server.address().port + '/v1/chat/completions',
    { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }] }) });
}

test('local token, provider and image validation before launch', async t => {
  const send = await setup(t, () => assert.fail('unexpected CLI call'));
  assert.equal((await send('codex', 'hello', 'wrong')).status, 401);
  assert.equal((await send('other', 'hello')).status, 400);
  assert.equal((await send('antigravity', [text, image])).status, 400);
  assert.equal((await send('codex', [text, { type: 'image_url', image_url: { url: 'file:///test' } }])).status, 400);
  assert.equal((await send('codex', [text, ...Array(5).fill(image)])).status, 400);
});

test('OpenAI-compatible responses with text and image attachments', async t => {
  const send = await setup(t, (model, prompt, signal, images) => model + prompt + images.length);
  for (const [model, content, expected] of [['codex', [text, image, image], 'codexhello2'], ['antigravity', 'hello', 'antigravityhello0']]) {
    const res = await send(model, content);
    assert.equal(res.status, 200);
    assert.equal((await res.json()).choices[0].message.content, expected);
  }
});

test('timeout cancels provider and frees the slot', async t => {
  const send = await setup(t, async (model, prompt, signal) => {
    if (prompt === 'next') return 'ok';
    await once(signal, 'abort');
    throw Error('aborted');
  }, 100);
  const first = send('codex', 'wait');
  assert.equal((await send('antigravity', 'wait')).status, 429);
  assert.equal((await first).status, 504);
  assert.equal((await send('codex', 'next')).status, 200);
});
