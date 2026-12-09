import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { loadConfig, updateConfig } from '../../src/server/config.ts';
import { readJsonFile, writeJsonFile } from '../../src/server/files.ts';
import {
  DEFAULT_DICT_SETTINGS,
  DEFAULT_HOTKEYS,
} from '../../src/shared/api.ts';
import { quiet, tempDir } from '../helpers/temp.ts';

const writeConfig = (dir: string, value: unknown): void =>
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(value));

describe('readJsonFile / writeJsonFile', () => {
  it('returns null for a missing file', t => {
    assert.equal(readJsonFile(path.join(tempDir(t), 'nope.json')), null);
  });

  it('writes into new folders and reads back', t => {
    const file = path.join(tempDir(t), 'a', 'b.json');
    writeJsonFile(file, { x: [1] }, 2);
    assert.deepEqual(readJsonFile(file), { x: [1] });
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "x": [\n    1\n  ]\n}\n');
    assert.ok(!fs.existsSync(`${file}.tmp`));
  });

  it('throws on malformed JSON', t => {
    const file = path.join(tempDir(t), 'bad.json');
    fs.writeFileSync(file, '{');
    assert.throws(() => readJsonFile(file), SyntaxError);
  });
});

describe('loadConfig', () => {
  it('gives the defaults without a config.json', t => {
    const c = loadConfig(tempDir(t));
    assert.equal(c.port, 7272);
    assert.deepEqual(c.dictionary, DEFAULT_DICT_SETTINGS);
    assert.deepEqual(c.hotkeys, DEFAULT_HOTKEYS);
  });

  it('merges nested objects over their defaults', t => {
    const dir = tempDir(t);
    writeConfig(dir, { port: 7373, dictionary: { entries: 3 } });
    const c = loadConfig(dir);
    assert.equal(c.port, 7373);
    assert.equal(c.dictionary.entries, 3);
    assert.equal(c.dictionary.examples, DEFAULT_DICT_SETTINGS.examples);
  });

  it('replaces impossible values with the default and warns', t => {
    const warnings = quiet(t);
    const dir = tempDir(t);
    writeConfig(dir, {
      port: 70000,
      theme: 'purple',
      readHeight: 1.5,
      desktopKeyIgnore: ['a', 1],
      dicts: [{ id: 'a.zip' }],
      dictionary: { entries: 99, width: 'huge', forms: 'yes' },
    });
    const c = loadConfig(dir);
    assert.equal(c.port, 7272);
    assert.equal(c.theme, 'auto');
    assert.equal(c.readHeight, 120);
    assert.deepEqual(c.desktopKeyIgnore, []);
    assert.deepEqual(c.dicts, []);
    assert.equal(c.dictionary.entries, DEFAULT_DICT_SETTINGS.entries);
    assert.equal(c.dictionary.width, DEFAULT_DICT_SETTINGS.width);
    assert.equal(c.dictionary.forms, DEFAULT_DICT_SETTINGS.forms);
    assert.equal(warnings().length, 8);
    assert.match(warnings()[0] ?? '', /\[config\] port = 70000 is not allowed/);
  });

  it('keeps only the hotkeys there are', t => {
    const dir = tempDir(t);
    // As an older version saved them: a scene description hotkey and its settings.
    writeConfig(dir, {
      hotkeys: { ocr: 'Alt+1', describe: 'Alt+W' },
      describe: { prompt: 'x' },
    });
    const c = loadConfig(dir);
    assert.deepEqual(c.hotkeys, { ...DEFAULT_HOTKEYS, ocr: 'Alt+1' });
  });

  it('refuses malformed JSON rather than overwrite it', t => {
    const dir = tempDir(t);
    fs.writeFileSync(path.join(dir, 'config.json'), '{ "port": ');
    assert.throws(() => loadConfig(dir), /is not valid JSON/);
  });
});

describe('updateConfig', () => {
  it('patches the running config and only the patched keys on disk', t => {
    const dir = tempDir(t);
    writeConfig(dir, { port: 7373, custom: 'kept' });
    const c = loadConfig(dir);
    updateConfig(c, dir, { theme: 'dark' });
    assert.equal(c.theme, 'dark');
    assert.deepEqual(readJsonFile(path.join(dir, 'config.json')), {
      port: 7373,
      custom: 'kept',
      theme: 'dark',
    });
  });

  it('creates config.json when there is none', t => {
    const dir = tempDir(t);
    updateConfig(loadConfig(dir), dir, { openBrowser: false });
    assert.deepEqual(readJsonFile(path.join(dir, 'config.json')), {
      openBrowser: false,
    });
  });
});
