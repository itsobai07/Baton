#!/usr/bin/env node
// baton: one hook script shared by Claude Code, Codex and Kimi Code.
//   node handoff.js <agent>   hook mode: event JSON on stdin
//   node handoff.js init      create .agents/handoff/ from the templates
//   node handoff.js status    is there a handoff, how old is it, and is it stale
//   node handoff.js export    print the handoff as one prompt to paste into any chat app
//   node handoff.js tell      print the update for a client, once it is free of technical words
//   node handoff.js list      every handoff on this machine, newest first
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const REL = '.agents/handoff';
// One line per repository that has had a handoff, so `list` need not scan the disk.
const INDEX = path.join(os.homedir(), '.baton');
const TEMPLATES = path.join(__dirname, '..', 'templates');
const PEOPLE = 'people.md'; // written only when someone asks for it
const REMIND_MS = 10 * 60000; // how long code may run ahead of the handoff within one turn
const SMALL = 5; // changed lines that can wait for the next update

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

// Agents may start in a subdirectory; the handoff lives at the repo root.
function repoRoot(cwd) {
  try { return git(cwd, 'rev-parse', '--show-toplevel').trim(); } catch { return cwd; }
}

function known() {
  try { return fs.readFileSync(INDEX, 'utf8').split('\n').filter(Boolean); } catch { return []; }
}

function remember(root) {
  try { if (!known().includes(root)) fs.appendFileSync(INDEX, root + '\n'); } catch {} // a read-only home must not break a hook
}

// What baton remembers between hooks. It lives inside .git, so it is never committed or pushed.
function memory(root) {
  const file = path.resolve(root, git(root, 'rev-parse', '--git-path', 'baton.json').trim());
  let data = {};
  try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {} // first use
  return { data, save: () => fs.writeFileSync(file, JSON.stringify(data)) };
}

const age = (file) => ago(fs.statSync(file).mtimeMs);
function ago(time) {
  const m = Math.round((Date.now() - time) / 60000);
  return m < 60 ? `${m} minute(s) ago` : m < 2880 ? `${Math.round(m / 60)} hour(s) ago` : `${Math.round(m / 1440)} day(s) ago`;
}

// A handoff belongs to one folder; say which, so the wrong project is obvious in the first line.
function label(root) {
  return `"${path.basename(root)}" (${root})`;
}

function list() {
  const shared = (root) => path.join(root, REL, 'HANDOFF.md');
  const live = known().filter((root) => fs.existsSync(shared(root)));
  if (!live.length) { console.log('baton: no handoffs on this machine yet.'); return; }
  live.sort((a, b) => fs.statSync(shared(b)).mtimeMs - fs.statSync(shared(a)).mtimeMs);
  console.log('baton: handoffs on this machine, newest first. Open a folder in your agent to continue that task.');
  for (const root of live) console.log(`- ${label(root)}, updated ${age(shared(root))}`);
}

function init(root) {
  const dest = path.join(root, REL);
  fs.cpSync(TEMPLATES, dest, { recursive: true, force: false, filter: (file) => path.basename(file) !== PEOPLE });
  const ignore = path.join(dest, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '.nag\n');
  remember(root);
  console.log(`baton: handoff files are in ${dest}`);
}

function status(root) {
  const shared = path.join(root, REL, 'HANDOFF.md');
  if (!fs.existsSync(shared)) { console.log(`baton: no handoff in ${root}. Ask an agent to "start a handoff" to create one.\n`); list(); return; }
  remember(root);
  console.log(`baton: the handoff for ${label(root)} was last updated ${age(shared)}.\n`);
  try { console.log(groundTruth(root, shared)); } catch { console.log('Not a git repository, so baton cannot check the handoff against the code.'); }
}

// For chat apps with no hooks and no access to the repository: everything in one paste.
function exportPrompt(root) {
  const shared = path.join(root, REL, 'HANDOFF.md');
  if (!fs.existsSync(shared)) { console.error(`baton: no handoff in ${root}, so there is nothing to export.`); process.exit(1); }
  console.log('I am continuing a coding task that another AI assistant started. You cannot see my files, so everything you know about the task is below. Start from "Next step", do not retry anything listed under "Decisions" as rejected, and ask me to paste any file you need.\n');
  console.log(`Project: ${path.basename(root)}\n`); // name only: this is pasted into a chat app, so keep the local path out
  console.log(fs.readFileSync(shared, 'utf8'));
  try { console.log(groundTruth(root, shared)); } catch {} // not a git repository
}

const TECHNICAL = [
  [/`/, 'code marks (`)'],
  [/\b[\w-]+\.(?:[cm]?[jt]sx?|css|html?|json|md|py|php|sql|ya?ml|sh|swift|vue|env)\b/i, 'a file name'],
  [/(?:^|\s)(?:[A-Za-z]:\\|\.{0,2}\/)\S+/, 'a folder path'],
  [/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/, 'a commit number'],
  [/localhost|127\.0\.0\.1/i, 'an address that only opens on your computer'],
  [/\b(?:api|endpoint|backend|frontend|refactor\w*|deploy\w*|commit\w*|merged?|branch|repo(?:sitory)?|database|migrations?|cach(?:e|ed|ing)|regex|middleware|schema|payload|npm|git|null|undefined|unit tests?|pull request)\b/i, 'a technical word'],
];

// The same task for someone who does not read code: a client, a boss, a friend.
function tell(root) {
  const file = path.join(root, REL, PEOPLE);
  const shared = path.join(root, REL, 'HANDOFF.md');
  const fail = (why) => { console.error(`baton: ${why}`); process.exit(1); };
  if (!fs.existsSync(shared)) fail(`no handoff in ${root}, so there is nothing to tell.`);
  if (!fs.existsSync(file)) {
    fs.copyFileSync(path.join(TEMPLATES, PEOPLE), file);
    fail(`created ${REL}/${PEOPLE}. Fill it in from HANDOFF.md, in the reader's language and in everyday words, then run this again.`);
  }
  const lines = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').split('\n').map((l) => l.trim());
  // A heading with nothing under it is left out, not sent empty.
  const text = lines.filter((l, i) => !/^# /.test(l) && !(/^## /.test(l) && !(lines.slice(i + 1).find(Boolean) || '## ').match(/^[^#]/)))
    .join('\n').replace(/^## (.*)$/gm, '*$1*').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) fail(`${REL}/${PEOPLE} is still empty.`);
  const words = text.split(/\s+/).length;
  const plain = text.replace(/https?:\/\/(?!localhost|127\.)\S+/g, ''); // a link they can open is fine
  const wrong = TECHNICAL.map(([re, what]) => [plain.match(re), what]).filter(([m]) => m).map(([m, what]) => `${what}: "${m[0].trim()}"`);
  if (words > 120) wrong.push(`${words} words; keep it under 120`);
  if (wrong.length) fail(`not ready for someone who does not read code. Reword ${REL}/${PEOPLE}:\n${wrong.map((w) => `- ${w}`).join('\n')}`);
  if (fs.statSync(file).mtimeMs < fs.statSync(shared).mtimeMs) console.error('baton: the handoff changed after this message was written. Check that it is still true.');
  console.log(text);
}

const COMMANDS = { init, status, export: exportPrompt, tell, list };

function start(root, agent, input) {
  const dir = path.join(root, REL);
  const shared = path.join(dir, 'HANDOFF.md');
  if (!fs.existsSync(shared)) return;
  remember(root);
  console.log(`baton: a previous session left a handoff for ${label(root)} in ${REL}/. Read it before acting, and keep HANDOFF.md current as you work. If the user means a different project, say so and run this script with "list".\n`);
  console.log(fs.readFileSync(shared, 'utf8'));
  const own = path.join(dir, `${agent}.md`);
  if (/^[a-z]+$/.test(agent) && fs.existsSync(own)) console.log(fs.readFileSync(own, 'utf8'));
  try { console.log(unfinished(root, input) + groundTruth(root, shared)); } catch {} // not a git repository
}

// Requests that earlier sessions never got to the end of.
function unfinished(root, input) {
  const turns = (memory(root).data.turns || []).filter((t) => t.session !== input.session_id); // a resumed session knows its own request
  if (!turns.length) return '';
  const each = turns.map((t) => `${t.agent}, sent ${ago(t.time)}${t.error ? `, ended by ${t.error}` : ''}:\n\n${t.prompt.replace(/^/gm, '> ')}\n\n`);
  return `## Cut off mid-task (recorded by baton)\n\nNo session finished the request(s) below. Unless one is still running in another window, some of the work may be half done. Compare with the changes listed further down before you continue.\n\n${each.join('')}`;
}

// Code changes git can see: uncommitted files, and the last commit unless it carried the handoff.
function changes(root) {
  const list = [];
  const entries = git(root, 'status', '--porcelain', '-z', '--untracked-files=all').split('\0');
  for (let i = 0; i < entries.length; i++) {
    const [kind, file] = [entries[i].slice(0, 2), entries[i].slice(3)];
    if (/[RC]/.test(kind)) i++; // the next entry is only the old name
    if (!file || file.startsWith(REL + '/')) continue;
    const isNew = kind === '??';
    try { list.push({ what: file, time: fs.statSync(path.join(root, file)).mtimeMs, isNew }); } catch {
      // Deleted. The folder it was in changed at that moment; when that is gone too, so did the one above.
      let dir = path.dirname(path.join(root, file));
      while (!fs.existsSync(dir)) dir = path.dirname(dir);
      list.push({ what: `${file} (deleted)`, time: fs.statSync(dir).mtimeMs, gone: true });
    }
  }
  try {
    const [head, ...files] = git(root, 'show', '--name-only', '--format=%ct %h %s', 'HEAD').trim().split('\n');
    // A commit that includes the handoff was handed off; its time is always later than the file's.
    if (!files.includes(`${REL}/HANDOFF.md`)) list.push({ what: `commit ${head.slice(head.indexOf(' ') + 1)}`, time: parseInt(head, 10) * 1000, isNew: true });
  } catch {} // no commits yet
  return list;
}

// Changed lines per file since the last commit.
function sizes(root) {
  const out = {};
  for (const line of git(root, 'diff', '--numstat', '--no-renames', '-z', 'HEAD').split('\0')) {
    const [added, removed, file] = line.split('\t');
    if (file) out[file] = (parseInt(added, 10) || 0) + (parseInt(removed, 10) || 0);
  }
  return out;
}

// What changed after the handoff was written. `small` means a few lines that can wait until they add up.
function behind(root, shared, mem) {
  const written = fs.statSync(shared).mtimeMs;
  const { base } = mem.data;
  const known = base && base.written === written ? base : null;
  const all = changes(root);
  const late = all.filter((c) => c.time > written && !(c.gone && known && known.gone.includes(c.what)));
  let small = false;
  try {
    const now = sizes(root);
    // Only a moment when the two agree is a fair starting point for counting.
    if (!late.length && !known) { mem.data.base = { written, sizes: now, gone: all.filter((c) => c.gone).map((c) => c.what) }; mem.save(); }
    if (known && late.length) {
      const moved = late.map((c) => (c.isNew || c.gone ? 0 : Math.abs((now[c.what] || 0) - (known.sizes[c.what] || 0))));
      small = moved.every((n) => n > 0) && moved.reduce((a, b) => a + b, 0) <= SMALL; // 0 means the same lines changed again, by how much is unknown
    }
  } catch {} // no commits yet, so nothing to count against
  return { late, small };
}

const names = (late) => late.slice(0, 5).map((c) => c.what).join(', ') + (late.length > 5 ? ` and ${late.length - 5} more` : '');

// Sections every handoff needs, when the file uses the usual headings and left them blank.
function blank(shared) {
  const text = fs.readFileSync(shared, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  return ['Goal', 'Next step'].filter((name) => new RegExp(`^## ${name}[ \\t]*\\r?\\n\\s*(?=## |$(?![\\s\\S]))`, 'm').test(text));
}

// Files the handoff points at that are not in the project: renamed, deleted, or never written.
function missing(root, shared) {
  const named = [...fs.readFileSync(shared, 'utf8').matchAll(/`((?:[\w@.-]+\/)*[\w@-][\w@.-]*\.[a-z]{1,5})`/g)].map((m) => m[1]);
  if (!named.length) return [];
  const files = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0');
  return [...new Set(named)].filter((n) => !fs.existsSync(path.join(root, n)) && !files.some((f) => f.endsWith('/' + n))).slice(0, 5);
}

// Facts the script collects itself, so the next agent need not trust what the last one wrote.
// A usage limit can kill a session mid-turn, before the stop check ever runs.
function groundTruth(root, shared) {
  const stale = behind(root, shared, memory(root)).late.map((c) => c.what);
  const out = ['## Repository state (collected by baton from git, not written by an agent)', ''];
  out.push(`- Branch: ${git(root, 'branch', '--show-current').trim() || '(detached)'}`);
  try { out.push('- Last commits:', git(root, 'log', '-3', '--format=  - %h %s').trimEnd()); } catch {} // no commits yet
  const lost = missing(root, shared);
  if (lost.length) out.push(`- HANDOFF.md names files that are not in the project: ${lost.join(', ')}`);
  if (!stale.length) return out.concat('- HANDOFF.md is newer than every code change git can see.').join('\n');
  out.push(`- STALE: ${stale.length} change(s) are newer than HANDOFF.md, so the last session may have been cut off before updating it. Check these against the handoff, trust the code where they disagree, and update HANDOFF.md first:`);
  out.push(...stale.slice(0, 20).map((f) => `  - ${f}`));
  if (stale.length > 20) out.push(`  - ...and ${stale.length - 20} more`);
  return out.join('\n');
}

function stop(root, input) {
  const dir = path.join(root, REL);
  const shared = path.join(dir, 'HANDOFF.md');
  if (!fs.existsSync(shared)) return 0;
  const mem = memory(root);
  const { late, small } = behind(root, shared, mem);
  const empty = blank(shared);
  const newest = Math.max(0, ...late.map((c) => c.time));
  // Never ask twice for the same thing: not every agent says that it was already sent back.
  const ask = late.length && !small ? String(newest) : empty.length && changes(root).length ? `blank ${empty}` : '';
  if (ask && !input.stop_hook_active && mem.data.asked !== ask) {
    mem.data.asked = ask;
    mem.save();
    const parts = [];
    if (late.length) parts.push(`these changed after ${REL}/HANDOFF.md was last updated: ${names(late)}. Bring its Done, Decisions and Next step sections up to date now (keep it under 60 lines)`);
    if (empty.length) parts.push(`${late.length ? 'fill in' : `${REL}/HANDOFF.md has nothing under`} ${empty.join(' and ')}${late.length ? ', which is empty' : '. Fill that in so the next agent can start'}`);
    console.error(`baton: ${parts.join('; ')}, then finish.`);
    return 2;
  }
  // This request is finished, and so is anything older: this session was shown it at the start.
  const mine = (mem.data.turns || []).find((t) => t.session === input.session_id);
  if (mine) { mem.data.turns = mem.data.turns.filter((t) => t.time > mine.time); mem.save(); }
  return 0;
}

// A limit can end the session at any moment of a long turn, so ask for a note on the way, without stopping the work.
function during(root, input) {
  const shared = path.join(root, REL, 'HANDOFF.md');
  if (!fs.existsSync(shared) || Date.now() - fs.statSync(shared).mtimeMs < REMIND_MS) return;
  const mem = memory(root);
  if (Date.now() - Math.max(mem.data.reminded || 0, ...(mem.data.turns || []).filter((t) => t.session === input.session_id).map((t) => t.time)) < REMIND_MS) return;
  const { late, small } = behind(root, shared, mem);
  if (!late.length || small) return;
  mem.data.reminded = Date.now();
  mem.save();
  const additionalContext = `baton: this turn is getting long and ${REL}/HANDOFF.md does not mention ${names(late)} yet. Add one line to Done and correct Next step now, then carry on. If a usage limit ends the session, that note is all the next agent gets.`;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: input.hook_event_name, additionalContext } }));
}

function asked(root, agent, input) {
  if (typeof input.prompt !== 'string' || !fs.existsSync(path.join(root, REL, 'HANDOFF.md'))) return;
  const mem = memory(root);
  const others = (mem.data.turns || []).filter((t) => t.session !== input.session_id);
  mem.data.turns = [...others, { agent, session: input.session_id, prompt: input.prompt.slice(0, 600), time: Date.now() }].slice(-3);
  mem.save();
}

function failed(root, input) {
  const mem = memory(root);
  const mine = (mem.data.turns || []).find((t) => t.session === input.session_id);
  if (!mine) return;
  mine.error = String(input.error || 'an error').slice(0, 80);
  mem.save();
}

function main() {
  const agent = process.argv[2] || '';
  if (Object.hasOwn(COMMANDS, agent)) { COMMANDS[agent](repoRoot(process.cwd())); return 0; }
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  // Kimi runs plugin hooks from the plugin folder, so trust the event's cwd over our own.
  const root = repoRoot(input.cwd || process.cwd());
  switch (input.hook_event_name) {
    case 'SessionStart': start(root, agent, input); break;
    case 'UserPromptSubmit': case 'TurnStarted': asked(root, agent, input); break; // Kimi Code calls it TurnStarted
    case 'PostToolUse': case 'PostToolBatch': during(root, input); break;
    case 'StopFailure': failed(root, input); break;
    case 'Stop': return stop(root, input);
  }
  return 0;
}

// Fail open: a handoff tool must never trap a session.
try { process.exitCode = main(); } catch (e) { if (Object.hasOwn(COMMANDS, process.argv[2] || '')) throw e; process.exitCode = 0; }
