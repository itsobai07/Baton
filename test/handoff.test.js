const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, execFileSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'skills', 'handoff', 'scripts', 'handoff.js');

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-'));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  return dir;
}

// A throwaway home folder, so the tests never touch the real handoff index.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-home-'));

function run(cwd, arg, input) {
  return spawnSync('node', [SCRIPT, arg], {
    cwd, encoding: 'utf8', env: { ...process.env, HOME, USERPROFILE: HOME }, input: input === undefined ? '' : JSON.stringify({ cwd, ...input }),
  });
}

// Set a file's modified time to `seconds` after a fixed base, so order is explicit.
function touch(file, seconds) {
  const t = new Date(Date.UTC(2026, 0, 1) + seconds * 1000);
  fs.utimesSync(file, t, t);
}

const NOTE = '# Handoff\n\n## Goal\n\nShip the shop.\n\n## Done\n\n## Decisions\n\n## Next step\n\nAdd the cart.\n';

function withHandoff(dir) {
  run(dir, 'init');
  const shared = path.join(dir, '.agents', 'handoff', 'HANDOFF.md');
  fs.writeFileSync(shared, NOTE);
  return shared;
}

function commit(dir) {
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], { cwd: dir });
}

const hook = (dir, event, input, agent = 'claude') => run(dir, agent, { hook_event_name: event, ...input });

test('init creates the files and does not overwrite them', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  for (const f of ['HANDOFF.md', 'claude.md', 'codex.md', 'kimi.md', 'gemini.md', 'cursor.md', '.gitignore']) {
    assert.ok(fs.existsSync(path.join(dir, '.agents', 'handoff', f)), f);
  }
  fs.writeFileSync(shared, 'mine');
  run(dir, 'init');
  assert.strictEqual(fs.readFileSync(shared, 'utf8'), 'mine');
});

test('session start prints nothing when there is no handoff', () => {
  const r = run(repo(), 'codex', { hook_event_name: 'SessionStart' });
  assert.strictEqual(r.status, 0);
  assert.strictEqual(r.stdout, '');
});

test('session start prints the shared file and only this agent\'s notes', () => {
  const dir = repo();
  fs.writeFileSync(withHandoff(dir), 'GOAL-TEXT');
  const r = run(dir, 'codex', { hook_event_name: 'SessionStart' });
  assert.match(r.stdout, /GOAL-TEXT/);
  assert.match(r.stdout, /Notes for Codex/);
  assert.doesNotMatch(r.stdout, /Notes for Kimi/);
});

test('session start works from a subdirectory', () => {
  const dir = repo();
  fs.writeFileSync(withHandoff(dir), 'GOAL-TEXT');
  const sub = path.join(dir, 'src');
  fs.mkdirSync(sub);
  assert.match(run(sub, 'claude', { hook_event_name: 'SessionStart' }).stdout, /GOAL-TEXT/);
});

test('session start flags code that changed after the handoff was written', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  touch(shared, 10);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  touch(path.join(dir, 'app.js'), 20);
  const r = run(dir, 'codex', { hook_event_name: 'SessionStart' });
  assert.match(r.stdout, /Branch: \S/);
  assert.match(r.stdout, /STALE: 1 change/);
  assert.match(r.stdout, /  - app\.js/);
});

test('session start says the handoff is current when nothing changed after it', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  touch(path.join(dir, 'app.js'), 10);
  touch(shared, 20);
  const r = run(dir, 'codex', { hook_event_name: 'SessionStart' });
  assert.match(r.stdout, /newer than every code change/);
  assert.doesNotMatch(r.stdout, /STALE/);
});

test('session start still briefs outside a git repository', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-plain-'));
  fs.writeFileSync(withHandoff(dir), 'GOAL-TEXT');
  const r = run(dir, 'claude', { hook_event_name: 'SessionStart' });
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /GOAL-TEXT/);
});

test('stop blocks once when code is newer than the handoff', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  touch(shared, 10);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  touch(path.join(dir, 'app.js'), 20);
  const first = run(dir, 'kimi', { hook_event_name: 'Stop' });
  assert.strictEqual(first.status, 2);
  assert.match(first.stderr, /HANDOFF\.md/);
  assert.strictEqual(run(dir, 'kimi', { hook_event_name: 'Stop' }).status, 0);
});

test('stop passes when the handoff is newer than the code', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  touch(path.join(dir, 'app.js'), 10);
  touch(shared, 20);
  assert.strictEqual(run(dir, 'claude', { hook_event_name: 'Stop' }).status, 0);
});

test('stop blocks after a commit that left the handoff behind', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  touch(shared, 10); // 2026-01-01, long before the commit below
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  execFileSync('git', ['add', 'app.js'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], { cwd: dir });
  assert.strictEqual(run(dir, 'codex', { hook_event_name: 'Stop' }).status, 2);
});

test('stop passes after a commit that includes the handoff', () => {
  const dir = repo();
  withHandoff(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  execFileSync('git', ['add', '-A'], { cwd: dir });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], { cwd: dir });
  assert.strictEqual(run(dir, 'codex', { hook_event_name: 'Stop' }).status, 0);
});

test('stop never blocks without a handoff, when already continuing, or on bad input', () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  assert.strictEqual(run(dir, 'claude', { hook_event_name: 'Stop' }).status, 0);
  touch(withHandoff(dir), 10);
  assert.strictEqual(run(dir, 'claude', { hook_event_name: 'Stop', stop_hook_active: true }).status, 0);
  assert.strictEqual(spawnSync('node', [SCRIPT, 'claude'], { cwd: dir, input: 'not json' }).status, 0);
});

test('status reports a missing handoff, then its age and what is stale', () => {
  const dir = repo();
  assert.match(run(dir, 'status').stdout, /no handoff/);
  touch(withHandoff(dir), 10);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  const out = run(dir, 'status').stdout;
  assert.match(out, /last updated \d+ (minute|hour|day)/);
  assert.match(out, /STALE: 1 change/);
});

test('export prints one paste-ready prompt, and fails without a handoff', () => {
  const dir = repo();
  assert.strictEqual(run(dir, 'export').status, 1);
  fs.writeFileSync(withHandoff(dir), 'GOAL-MARKER');
  const r = run(dir, 'export');
  assert.strictEqual(r.status, 0);
  assert.match(r.stdout, /^I am continuing a coding task/);
  assert.match(r.stdout, /GOAL-MARKER/);
  assert.match(r.stdout, /Repository state/);
});

test('briefing, status and export name the project', () => {
  const dir = repo();
  const name = path.basename(dir);
  fs.writeFileSync(withHandoff(dir), 'GOAL-TEXT');
  assert.ok(run(dir, 'codex', { hook_event_name: 'SessionStart' }).stdout.includes(`handoff for "${name}"`));
  assert.ok(run(dir, 'status').stdout.includes(`handoff for "${name}"`));
  const exported = run(dir, 'export').stdout;
  assert.ok(exported.includes(`Project: ${name}`));
  assert.ok(!exported.includes(path.dirname(dir)), 'export must not contain the local path');
});

test('list shows every handoff newest first and leaves out deleted ones', () => {
  const [older, newer, gone] = [repo(), repo(), repo()];
  touch(withHandoff(older), 10);
  touch(withHandoff(newer), 20);
  withHandoff(gone);
  fs.rmSync(path.join(gone, '.agents'), { recursive: true });
  const out = run(repo(), 'list').stdout;
  assert.ok(out.includes(path.basename(newer)), 'newer is listed');
  assert.ok(out.indexOf(path.basename(newer)) < out.indexOf(path.basename(older)), 'newest first');
  assert.ok(!out.includes(path.basename(gone)), 'deleted handoff is not listed');
  assert.ok(run(repo(), 'status').stdout.includes(path.basename(newer)), 'status without a handoff points at the others');
});

test('a request that was cut off is shown to the next session, and only to it', () => {
  const dir = repo();
  withHandoff(dir);
  hook(dir, 'UserPromptSubmit', { session_id: 'a', prompt: 'make the cart remember items\nand test it' });
  hook(dir, 'StopFailure', { session_id: 'a', error: 'rate_limit' });
  assert.doesNotMatch(hook(dir, 'SessionStart', { session_id: 'a', source: 'compact' }).stdout, /Cut off/);
  const out = hook(dir, 'SessionStart', { session_id: 'b' }, 'codex').stdout;
  assert.match(out, /Cut off mid-task/);
  assert.match(out, /claude, sent 0 minute\(s\) ago, ended by rate_limit/);
  assert.match(out, /> make the cart remember items\n> and test it/);
  assert.strictEqual(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).includes('baton.json'), false);
  hook(dir, 'UserPromptSubmit', { session_id: 'b', prompt: 'go on' }, 'codex');
  const both = hook(dir, 'SessionStart', { session_id: 'c' }).stdout;
  assert.ok(both.indexOf('remember items') < both.indexOf('go on'), 'a second cut-off keeps the first request');
  assert.strictEqual(hook(dir, 'Stop', { session_id: 'b' }, 'codex').status, 0);
  assert.doesNotMatch(hook(dir, 'SessionStart', { session_id: 'c' }).stdout, /Cut off/);
});

test('nothing is recorded where no handoff was started', () => {
  const dir = repo();
  assert.strictEqual(hook(dir, 'UserPromptSubmit', { session_id: 'a', prompt: 'hello' }).status, 0);
  assert.ok(!fs.existsSync(path.join(dir, '.git', 'baton.json')));
});

test('a few changed lines wait until they add up', () => {
  const dir = repo();
  touch(withHandoff(dir), 10);
  const app = path.join(dir, 'app.js');
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  fs.writeFileSync(app, lines.join('\n'));
  commit(dir);
  assert.strictEqual(hook(dir, 'Stop').status, 0);
  lines[3] = 'typo fixed';
  fs.writeFileSync(app, lines.join('\n'));
  assert.strictEqual(hook(dir, 'Stop').status, 0, 'one line can wait');
  for (let i = 5; i < 12; i++) lines[i] = 'rewritten';
  fs.writeFileSync(app, lines.join('\n'));
  const r = hook(dir, 'Stop');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /last updated: app\.js\./);
});

test('a deleted file counts as a change', () => {
  const dir = repo();
  touch(withHandoff(dir), 10);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'old.js'), 'x');
  fs.writeFileSync(path.join(dir, 'src', 'kept.js'), 'x');
  commit(dir);
  assert.strictEqual(hook(dir, 'Stop').status, 0);
  fs.rmSync(path.join(dir, 'src', 'old.js'));
  const r = hook(dir, 'Stop');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /src\/old\.js \(deleted\)/);
});

test('a renamed file is reported under its new name only', () => {
  const dir = repo();
  touch(withHandoff(dir), 10);
  fs.writeFileSync(path.join(dir, 'before.js'), 'same text\n'.repeat(9));
  commit(dir);
  execFileSync('git', ['mv', 'before.js', 'after.js'], { cwd: dir });
  const now = new Date();
  fs.utimesSync(path.join(dir, 'after.js'), now, now);
  const out = run(dir, 'status').stdout;
  assert.match(out, /  - after\.js/);
  assert.doesNotMatch(out, /before\.js/);
});

test('stop asks once for a section that was left blank', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  touch(path.join(dir, 'app.js'), 10);
  fs.writeFileSync(shared, NOTE.replace('Add the cart.', '<!-- later -->'));
  touch(shared, 20);
  const r = hook(dir, 'Stop');
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /nothing under Next step/);
  assert.strictEqual(hook(dir, 'Stop').status, 0);
});

test('the briefing names files the handoff mentions that are not there', () => {
  const dir = repo();
  const shared = withHandoff(dir);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'cart.js'), 'x');
  fs.appendFileSync(shared, 'See `cart.js`, `src/cart.js`, `src/gone.js` and `npm test`.');
  assert.match(hook(dir, 'SessionStart').stdout, /not in the project: src\/gone\.js\n/);
});

test('a long turn is reminded once, without being stopped', () => {
  const dir = repo();
  touch(withHandoff(dir), 10);
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  const first = hook(dir, 'PostToolUse');
  assert.strictEqual(first.status, 0);
  const out = JSON.parse(first.stdout).hookSpecificOutput;
  assert.strictEqual(out.hookEventName, 'PostToolUse');
  assert.match(out.additionalContext, /does not mention app\.js/);
  assert.strictEqual(hook(dir, 'PostToolUse').stdout, '');
});

test('a turn that has just begun is left alone', () => {
  const dir = repo();
  touch(withHandoff(dir), 10);
  hook(dir, 'UserPromptSubmit', { session_id: 'a', prompt: 'go' });
  fs.writeFileSync(path.join(dir, 'app.js'), 'x');
  assert.strictEqual(hook(dir, 'PostToolUse', { session_id: 'a' }).stdout, '');
});

test('tell refuses technical words and prints the rest ready to paste', () => {
  const dir = repo();
  assert.match(run(dir, 'tell').stderr, /no handoff/);
  withHandoff(dir);
  assert.match(run(dir, 'tell').stderr, /created .*people\.md/);
  const file = path.join(dir, '.agents', 'handoff', 'people.md');
  assert.match(run(dir, 'tell').stderr, /still empty/);
  fs.writeFileSync(file, '# For people\n\n## Done\n\n- Deployed the API, see `cart.js` on localhost:3000\n');
  const bad = run(dir, 'tell');
  assert.strictEqual(bad.status, 1);
  assert.strictEqual(bad.stdout, '');
  for (const what of ['code marks', 'a file name: "cart.js"', 'only opens on your computer', 'a technical word: "Deployed"']) assert.ok(bad.stderr.includes(what), what);
  fs.writeFileSync(file, '# For people\n\n<!-- note -->\n## تم\n\n- صار بإمكان الزبون حفظ السلة: https://shop.example/cart.html\n\n## التالي\n\n## أحتاج منك\n\n- صور المنتجات الجديدة\n');
  const good = run(dir, 'tell');
  assert.strictEqual(good.status, 0, good.stderr);
  assert.strictEqual(good.stdout, '*تم*\n\n- صار بإمكان الزبون حفظ السلة: https://shop.example/cart.html\n\n*أحتاج منك*\n\n- صور المنتجات الجديدة\n');
});

test('every hook file listens to the same moments', () => {
  const root = path.join(__dirname, '..');
  const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')).hooks;
  const shared = ['SessionStart', 'Stop'];
  assert.deepStrictEqual(Object.keys(read('hooks/hooks.json')).sort(), [...shared, 'PostToolUse', 'StopFailure', 'UserPromptSubmit'].sort());
  assert.deepStrictEqual(Object.keys(read('hooks/codex.json')).sort(), [...shared, 'PostToolUse', 'UserPromptSubmit'].sort());
  assert.deepStrictEqual(read('kimi.plugin.json').map((h) => h.event).sort(), [...shared, 'PostToolBatch', 'StopFailure', 'TurnStarted'].sort());
});

test('the Codex plugin manifest points at files that exist', () => {
  const root = path.join(__dirname, '..');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, '.codex-plugin', 'plugin.json'), 'utf8'));
  assert.strictEqual(manifest.version, require('../package.json').version);
  const hooks = JSON.parse(fs.readFileSync(path.join(root, manifest.hooks), 'utf8')).hooks;
  for (const event of ['SessionStart', 'Stop']) {
    const file = hooks[event][0].hooks[0].command.match(/\$\{PLUGIN_ROOT\}\/([^"]+)/)[1];
    assert.ok(fs.existsSync(path.join(root, file)), file);
  }
});
