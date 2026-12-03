import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { spawnJsonLines } from '../../src/server/jsonl.ts';
import { quiet } from '../helpers/temp.ts';

/** Run a Node script as the child and collect what it says until it exits. */
function run(
  script: string,
  input: string[] = [],
  command = process.execPath,
): Promise<{ messages: unknown[]; code: number | null }> {
  return new Promise(resolve => {
    const messages: unknown[] = [];
    const p = spawnJsonLines(
      command,
      ['-e', script],
      'test',
      m => messages.push(m),
      code => resolve({ messages, code }),
    );
    for (const line of input) p.writeLine(line);
    p.proc.stdin.end();
  });
}

describe('spawnJsonLines', () => {
  it('parses one JSON object per line and skips blank lines', async () => {
    const r = await run(
      `console.log('{"a":1}'); console.log(''); console.log('  [2]  ')`,
    );
    assert.deepEqual(r.messages, [{ a: 1 }, [2]]);
    assert.equal(r.code, 0);
  });

  it('logs bad output instead of throwing', async t => {
    const errors = quiet(t, 'error');
    const r = await run(`console.log('oops'); console.log('{}')`);
    assert.deepEqual(r.messages, [{}]);
    assert.match(errors().join('\n'), /\[test\] bad output/);
  });

  it('writes lines to stdin', async () => {
    const echo = `require('readline').createInterface({input:process.stdin}).on('line',l=>console.log(JSON.stringify({got:l})))`;
    const r = await run(echo, ['one', 'two']);
    assert.deepEqual(r.messages, [{ got: 'one' }, { got: 'two' }]);
  });

  it('reports the exit code', async t => {
    quiet(t, 'error');
    assert.equal((await run('process.exit(3)')).code, 3);
  });

  it('ends with null when the command cannot start', async t => {
    const errors = quiet(t, 'error');
    const r = await run('', [], 'firefly-no-such-command');
    assert.equal(r.code, null);
    assert.match(errors().join('\n'), /\[test\]/);
  });
});
