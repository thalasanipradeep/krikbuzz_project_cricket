import test from 'node:test';
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { bowl, newInnings, points } from './game.js';
import { compute } from './ai.js';

test('wides do not count as legal balls', () => {
  const { ball } = bowl(newInnings(), () => 0.01);
  assert.equal(ball.score.overs, '0.0');
  assert.equal(ball.score.runs, 1);
});
test('prediction scoring', () => {
  assert.equal(points('6-10', '6-10'), 10);
  assert.equal(points('0-5', '6-10'), 3);
  assert.equal(points('0-5', '11+'), 0);
});
test('unknown questions are refused', () => {
  assert.match(compute({ intent: 'unknown' }, [{ batter: 'a', bowler: 'b', runs: 1 }]), /can’t answer/);
});
test('health and admin-only contract', async t => {
  const server = spawn('node', ['server.js'], { env: { ...process.env, PORT: '3999', DB_FILE: ':memory:', GROQ_API_KEY: '' } });
  t.after(() => server.kill());
  await new Promise(ok => server.stdout.once('data', ok));
  const url = 'http://localhost:3999/api/';
  assert.deepEqual(await (await fetch(url + 'health')).json(), { status: 'ok' });
  assert.equal((await fetch(url + 'matches/demo/simulate', { method: 'POST' })).status, 401);
});
