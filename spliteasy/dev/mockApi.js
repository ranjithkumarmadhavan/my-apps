// In-memory stand-in for the PHP APIs so the app runs with `npm run dev` (no PHP or MySQL):
//   /api/auth.php            -> landing/public/api/auth.php (shared accounts)
//   /spliteasy/api/index.php -> spliteasy/public/api/index.php
// Keep behaviour in sync with those files. Data resets when the dev server restarts.
//
// Seeded test accounts:
//   demo@spliteasy.test / demo1234   system admin here, with a sample trip
//   meera@spliteasy.test / meera1234 ordinary user, with her own group (sees the WhatsApp number pop-up)
import { createCipheriv, createECDH, createHash, generateKeyPairSync, hkdfSync, randomBytes, scryptSync, sign, timingSafeEqual } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { allocate, formatMoney, MAX_AMOUNT } from '../src/lib/money.js';

const SESSION_COOKIE = 'apps_session';
const SESSION_DAYS = 30;
const CATEGORIES = ['food', 'travel', 'stay', 'shopping', 'fun', 'bills', 'other'];
const ACTIVITY_LIMIT = 100;
const NOTE_MAX = 2000;
const NOTES_PER_GROUP = 200;
const CONTACTS_PER_GROUP = 100;
const CONTACT_KINDS = ['driver', 'hotel', 'guide', 'food', 'emergency', 'other'];
const IDEA_APPS = ['spliteasy', 'site', 'new', 'other'];
const IDEA_STATUSES = ['new', 'planned', 'done'];
const FEATURES = ['budget', 'kitty', 'checklist', 'plan', 'polls', 'quick', 'docs', 'food']; // optional trip tools, per group
// Features the system admin can switch off for everyone (mirrors SWITCHES / ACTION_SWITCH in index.php).
const SWITCHES = ['budget', 'kitty', 'plan', 'docs', 'checklist', 'polls', 'quick', 'split_last', 'offline', 'close', 'summary', 'remind', 'shortcut', 'push', 'later', 'private', 'mybudget', 'duplicate', 'expense_notes', 'categories', 'food', 'doc_done', 'swipe', 'insights_filters'];
const ACTION_SWITCH = {
  save_my_note: 'expense_notes', save_category: 'categories', delete_category: 'categories',
  save_later: 'later', save_private: 'private', my_budget: 'mybudget',
  save_item: 'checklist', toggle_item: 'checklist', delete_item: 'checklist',
  save_plan: 'plan', delete_plan: 'plan',
  create_poll: 'polls', vote_poll: 'polls', close_poll: 'polls', delete_poll: 'polls',
  save_doc: 'docs', delete_doc: 'docs', doc_file: 'docs',
  toggle_doc: 'docs',
  save_food: 'food', toggle_food: 'food', delete_food: 'food',
  remind: 'remind',
  push_subscribe: 'push', push_test: 'push',
};
const CHECKLIST_MAX = 300;
const PLAN_MAX = 300;
const POLLS_MAX = 100;
const DOCS_MAX = 50;
const FOOD_MAX = 200;
const PRIVATE_MAX = 1000;
const CATEGORIES_MAX = 30;
const EXPENSE_NOTE_MAX = 500;
const DOC_BYTES = 10485760; // 10 MB per file
const DOC_KINDS = ['flight', 'stay', 'cab', 'train', 'entry', 'other'];
const PUSH_KINDS = ['money', 'tags', 'remind', 'tickets', 'polls', 'items'];
const PUSH_DEFAULT_KINDS = ['money', 'tags', 'remind', 'tickets'];
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'];
const PUSH_SUBS_PER_USER = 10;
const ADMIN_EMAILS = ['demo@spliteasy.test']; // the PHP has the real one
const ADMIN_MEMBER = 0; // member id used for changes by the system admin, who is never a member
const ADMIN_LIST_LIMIT = 200;

class Fail extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const fail = (msg, status) => {
  throw new Fail(msg, status);
};

const now = () => Math.floor(Date.now() / 1000);
const token = (bytes = 32) => randomBytes(bytes).toString('hex');
const sha = (s) => createHash('sha256').update(s).digest('hex');
const hashPassword = (p) => {
  const salt = token(8);
  return `${salt}:${scryptSync(p, salt, 32).toString('hex')}`;
};
const checkPassword = (p, stored) => {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(String(p), salt, 32), Buffer.from(hash, 'hex'));
};

const cleanText = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanEmail = (v) => {
  const e = String(v ?? '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 190 ? e : '';
};
const cleanCurrency = (v) => {
  const c = String(v ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(c) ? c : '';
};
const cleanUpi = (v) => {
  const u = String(v ?? '').trim();
  if (u === '') return '';
  return /^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9.-]{1,32}$/.test(u) ? u : null;
};
const validPassword = (p) => typeof p === 'string' && p.length >= 8 && p.length <= 200;
const validEmoji = (e) => {
  const s = String(e ?? '').trim();
  return s && [...s].length <= 4 ? s : '👥';
};
const validDate = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d ?? ''));
  const dt = m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (!m || dt.getUTCMonth() !== +m[2] - 1 || dt.getUTCDate() !== +m[3]) fail('Please pick a valid date');
  return d;
};
const validAmount = (a) => {
  if (!Number.isInteger(a) || a <= 0 || a > MAX_AMOUNT) fail('Please enter a valid amount');
  return a;
};

// ---------- data ----------
const db = {
  users: [], // { id, email, name, passwordHash, googleSub, emailVerified, upi, currency, createdAt, lastSeen }
  sessions: new Map(), // tokenHash -> { userId, expires }
  resets: new Map(), // tokenHash -> { userId, expires }
  groups: [], // { id, name, emoji, currency, rates, inviteToken, ownerId, version, seq, updatedAt }
  members: [], // { id, groupId, userId, name, upi, removed }
  expenses: [], // { id, groupId, desc, currency, amount, date, category, splitType, seq, version, payers, shares, createdBy, updatedBy, createdAt, updatedAt, deleted }
  later: [], // { id, groupId, title, currency, total, due, version, by }
  categories: [], // { id, groupId, name, emoji, by }: a group's own; expenses store "c<id>"
  expenseNotes: [], // { expenseId, m, note }: a person's own note on a shared expense, only they see it
  privates: [], // { id, groupId, by, desc, currency, amount, date, category, clientId, createdAt }: only `by` ever sees them
  payments: [], // { id, groupId, from, to, currency, amount, date, note, createdBy, createdAt, deleted }
  notes: [], // { id, groupId, body, pinned, version, by, createdAt, updatedAt, tags: [{ m, by, at, seen }] }
  contacts: [], // { id, groupId, name, kind, phone, phone2, info, version, by, createdAt, updatedAt }
  checklist: [], // { id, groupId, text, kind: pack|todo, assignee, done, doneBy, by, createdAt, updatedAt }
  food: [], // { id, groupId, dish, place, link, done, doneBy, version, by, createdAt, updatedAt }
  plan: [], // { id, groupId, day, time, title, place, contactId, details, version, by, createdAt, updatedAt }
  polls: [], // { id, groupId, question, options, multi, closed, by, createdAt, votes: [{ m, c }] }
  docs: [], // { id, groupId, title, kind, from, to, time, planId, private, file, mime, size, done, doneBy, version, by, createdAt, updatedAt }
  files: new Map(), // stored name -> Buffer (the PHP keeps them in a folder outside the website)
  switchesOff: new Set(), // features the system admin switched off for everyone
  pushSubs: [], // { id, userId, endpoint, p256dh, auth, tz, createdAt }
  pushPrefs: new Map(), // userId -> { kinds, morningSent }
  pushReminds: new Map(), // `${groupId}:${from}:${to}` -> at
  pushLog: [], // what would have been sent: { userId, endpoint, payload, at } (the PHP really sends it)
  ideas: [], // admin's idea board { id, body, app, priority, status, createdAt, updatedAt }
  activity: [], // { id, groupId, by, at, ...data }
  ids: {},
};
const nextId = (k) => (db.ids[k] = (db.ids[k] ?? 0) + 1);

// Needs a proven address, not just a matching one: sign-up doesn't verify emails.
const isAdmin = (u) => u.emailVerified && ADMIN_EMAILS.includes(u.email);

const WHATSAPP_HELP = 'Please check the WhatsApp number: a 10-digit Indian mobile, or + and the country code for other countries';
/** Mirrors clean_whatsapp in landing/public/api/lib/bootstrap.php. */
function cleanWhatsapp(value) {
  const v = String(value ?? '').trim().replace(/[\s().-]/g, '');
  if (!v) return '';
  const m = /^0?([6-9]\d{9})$/.exec(v);
  if (m) return `+91${m[1]}`;
  return /^\+[1-9]\d{7,14}$/.test(v) ? v : null;
}

const userView = (u) => ({
  id: u.id,
  name: u.name,
  email: u.email,
  upi: u.upi ?? '',
  whatsapp: u.whatsapp ?? '',
  askWhatsapp: !u.whatsapp && !u.whatsappAsked,
  currency: u.currency,
  hasPassword: u.passwordHash !== null,
  google: u.googleSub !== null,
  isAdmin: isAdmin(u),
});

// ---------- auth (mirrors api/auth.php) ----------

async function verifyGoogle(credential) {
  const clientId = process.env.GOOGLE_CLIENT_ID ?? '';
  if (!clientId || !/^[A-Za-z0-9._-]+$/.test(credential)) return null;
  try {
    const r = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`);
    if (r.status !== 200) return null;
    const t = await r.json();
    const ok =
      t.aud === clientId &&
      ['accounts.google.com', 'https://accounts.google.com'].includes(t.iss) &&
      Number(t.exp) > now() &&
      t.email_verified === 'true' &&
      t.sub &&
      t.email;
    return ok ? t : null;
  } catch {
    return null;
  }
}

function startSession(ctx, userId) {
  const t = token();
  db.sessions.set(sha(t), { userId, expires: now() + SESSION_DAYS * 86400 });
  ctx.setCookie(t, SESSION_DAYS * 86400);
}

function currentUser(ctx) {
  const t = ctx.cookie;
  if (!t || !/^[a-f0-9]{64}$/.test(t)) return null;
  const s = db.sessions.get(sha(t));
  if (!s || s.expires <= now()) return null;
  const u = db.users.find((x) => x.id === s.userId) ?? null;
  if (u) u.lastSeen = now();
  return u;
}

function requireUser(ctx) {
  const u = currentUser(ctx);
  if (!u) fail('Please sign in', 401);
  return u;
}

async function auth(body, ctx) {
  const action = String(body.action ?? '');
  switch (action) {
    case 'config':
      return { googleClientId: process.env.GOOGLE_CLIENT_ID ?? '' };

    case 'me': {
      const u = currentUser(ctx);
      return { user: u ? userView(u) : null };
    }

    case 'signup': {
      const name = cleanText(body.name, 60);
      const email = cleanEmail(body.email);
      if (!name) fail('Please enter your name');
      if (!email) fail('Please enter a valid email');
      if (!validPassword(body.password)) fail('Password must be at least 8 characters');
      const whatsapp = cleanWhatsapp(body.whatsapp);
      if (whatsapp === null) fail(WHATSAPP_HELP);
      if (db.users.some((u) => u.email === email)) fail('An account with this email already exists. Sign in instead.', 409);
      const u = {
        id: nextId('users'),
        email,
        name,
        passwordHash: hashPassword(body.password),
        googleSub: null,
        emailVerified: false,
        upi: null,
        whatsapp: whatsapp || null,
        whatsappAsked: true, // they saw the optional field at sign-up
        currency: cleanCurrency(body.currency) || 'INR',
        createdAt: now(),
        lastSeen: 0,
      };
      db.users.push(u);
      startSession(ctx, u.id);
      return { user: userView(u) };
    }

    case 'login': {
      const email = cleanEmail(body.email);
      const u = db.users.find((x) => x.email === email);
      if (!u || u.passwordHash === null || !checkPassword(body.password ?? '', u.passwordHash)) {
        if (u && u.passwordHash === null) {
          fail('This account uses Google sign-in. Continue with Google, or reset your password to set one.', 401);
        }
        fail('Wrong email or password', 401);
      }
      startSession(ctx, u.id);
      return { user: userView(u) };
    }

    case 'google': {
      const t = await verifyGoogle(String(body.credential ?? ''));
      if (!t) fail('Google sign-in failed. Please try again.', 401);
      const email = cleanEmail(t.email);
      let u = db.users.find((x) => x.googleSub === t.sub) ?? db.users.find((x) => x.email === email);
      if (u) {
        if (u.googleSub === null) {
          if (!u.emailVerified) {
            u.passwordHash = null;
            for (const [k, s] of db.sessions) if (s.userId === u.id) db.sessions.delete(k);
          }
          u.googleSub = t.sub;
          u.emailVerified = true;
        }
      } else {
        u = {
          id: nextId('users'),
          email,
          name: cleanText(t.name, 60) || email.split('@')[0],
          passwordHash: null,
          googleSub: t.sub,
          emailVerified: true,
          upi: null,
          currency: 'INR',
          createdAt: now(),
          lastSeen: 0,
        };
        db.users.push(u);
      }
      startSession(ctx, u.id);
      return { user: userView(u) };
    }

    case 'logout':
      if (ctx.cookie) db.sessions.delete(sha(ctx.cookie));
      ctx.setCookie('', -1);
      return { ok: true };

    case 'forgot': {
      const email = cleanEmail(body.email);
      let returnTo = String(body.returnTo ?? '/');
      if (!/^\/([a-z0-9-]+\/)?$/.test(returnTo)) returnTo = '/';
      const u = db.users.find((x) => x.email === email);
      if (u) {
        const t = token();
        db.resets.set(sha(t), { userId: u.id, expires: now() + 3600 });
        // No mail locally: print the link (the PHP emails it instead).
        const link = `http://localhost:5174${returnTo}reset?token=${t}`;
        console.log(`\n[mock mail] Password reset for ${u.email}: ${link}\n`);
      }
      return { ok: true };
    }

    case 'reset': {
      if (!validPassword(body.password)) fail('Password must be at least 8 characters');
      const r = db.resets.get(sha(String(body.token ?? '')));
      if (!r || r.expires <= now()) fail('This reset link has expired. Ask for a new one.', 410);
      const u = db.users.find((x) => x.id === r.userId);
      u.passwordHash = hashPassword(body.password);
      u.emailVerified = true;
      for (const [k, v] of db.resets) if (v.userId === u.id) db.resets.delete(k);
      for (const [k, s] of db.sessions) if (s.userId === u.id) db.sessions.delete(k);
      startSession(ctx, u.id);
      return { user: userView(u) };
    }

    case 'profile': {
      const u = requireUser(ctx);
      const name = cleanText(body.name ?? u.name, 60);
      const upi = cleanUpi(body.upi ?? u.upi ?? '');
      const currency = cleanCurrency(body.currency ?? u.currency);
      const whatsapp = cleanWhatsapp(body.whatsapp ?? u.whatsapp ?? '');
      if (!name) fail('Please enter your name');
      if (upi === null) fail("That UPI ID doesn't look right (example: name@okaxis)");
      if (whatsapp === null) fail(WHATSAPP_HELP);
      if (!currency) fail('Unknown currency');
      Object.assign(u, { name, upi: upi || null, currency, whatsapp: whatsapp || null, whatsappAsked: true });
      return { user: userView(u) };
    }

    case 'whatsapp': {
      const u = requireUser(ctx);
      const whatsapp = body.skip ? '' : cleanWhatsapp(body.whatsapp);
      if (whatsapp === null) fail(WHATSAPP_HELP);
      Object.assign(u, { whatsapp: whatsapp || u.whatsapp || null, whatsappAsked: true });
      return { user: userView(u) };
    }

    case 'password': {
      const u = requireUser(ctx);
      if (u.passwordHash !== null && !checkPassword(body.current ?? '', u.passwordHash)) fail('Current password is wrong', 401);
      if (!validPassword(body.password)) fail('Password must be at least 8 characters');
      u.passwordHash = hashPassword(body.password);
      return { ok: true };
    }

    case 'delete_account': {
      const u = requireUser(ctx);
      if (body.confirm !== 'DELETE') fail('Type DELETE to confirm');
      if (u.passwordHash !== null && !checkPassword(body.password ?? '', u.passwordHash)) fail('Password is wrong', 401);
      spliteasyDeleteUser(u);
      for (const [k, s] of db.sessions) if (s.userId === u.id) db.sessions.delete(k);
      for (const [k, r] of db.resets) if (r.userId === u.id) db.resets.delete(k);
      db.users = db.users.filter((x) => x !== u);
      ctx.setCookie('', -1);
      return { ok: true };
    }

    default:
      fail('Unknown action');
  }
}

// ---------- SplitEasy (mirrors spliteasy/public/api/index.php) ----------

/** Mirrors spliteasy/public/api/on-account-delete.php. */
function spliteasyDeleteUser(user) {
  db.pushSubs = db.pushSubs.filter((x) => x.userId !== user.id); // the PHP's foreign keys do this
  db.pushPrefs.delete(user.id);
  const mine = new Set(db.members.filter((m) => m.userId === user.id).map((m) => m.id));
  for (const d of db.docs.filter((x) => x.private && mine.has(x.by))) db.files.delete(d.file);
  db.docs = db.docs.filter((x) => !(x.private && mine.has(x.by)));
  db.privates = db.privates.filter((x) => !mine.has(x.by));
  db.expenseNotes = db.expenseNotes.filter((x) => !mine.has(x.m));
  for (const g of db.groups.filter((x) => x.ownerId === user.id)) {
    const heir = db.members
      .filter((m) => m.groupId === g.id && m.userId !== null && m.userId !== user.id && !m.removed)
      .sort((a, b) => a.id - b.id)[0];
    if (heir) g.ownerId = heir.userId;
    else {
      for (const k of ['members', 'expenses', 'later', 'categories', 'privates', 'payments', 'notes', 'contacts', 'checklist', 'food', 'plan', 'polls', 'docs', 'activity']) db[k] = db[k].filter((x) => x.groupId !== g.id);
      db.groups = db.groups.filter((x) => x !== g);
    }
  }
  for (const m of db.members.filter((x) => x.userId === user.id)) {
    Object.assign(m, { userId: null, name: user.name, upi: null, myBudget: 0 });
    logActivity(m.groupId, m.id, { type: 'account_deleted', name: user.name });
    bump(db.groups.find((g) => g.id === m.groupId));
  }
}

function membership(groupId, uid) {
  const group = db.groups.find((g) => g.id === groupId);
  const me = group && db.members.find((m) => m.groupId === group.id && m.userId === uid && !m.removed);
  if (group && !me && isAdmin(db.users.find((u) => u.id === uid))) return [group, ADMIN_MEMBER];
  if (!group || !me) fail('Group not found', 404);
  return [group, me.id];
}

const memberIds = (gid, activeOnly) =>
  db.members.filter((m) => m.groupId === gid && (!activeOnly || !m.removed)).map((m) => m.id);

function bump(group) {
  group.version += 1;
  group.updatedAt = now();
}

const bumpQuiet = (group) => (group.version += 1);
const ownCategories = (gid) => db.categories.filter((c) => c.groupId === gid).map((c) => `c${c.id}`);
const cleanCategory = (gid, v) => (typeof v === 'string' && [...CATEGORIES, ...ownCategories(gid)].includes(v) ? v : '');
function saveMyNote(expenseId, m, note) {
  db.expenseNotes = db.expenseNotes.filter((n) => !(n.expenseId === expenseId && n.m === m));
  if (note) db.expenseNotes.push({ expenseId, m, note });
}
function laterTotal(value, paid) {
  if (!Number.isInteger(value) || value > MAX_AMOUNT) fail('Please enter the full price');
  if (value <= paid) fail("The full price must be more than what's already paid");
  return value;
}
const laterPaid = (id) => db.expenses.filter((e) => e.laterId === id && !e.deleted).reduce((s, e) => s + e.amount, 0);

function logActivity(gid, by, data) {
  db.activity.push({ id: nextId('activity'), groupId: gid, by, at: now(), ...data });
}

function memberNet(gid, mid) {
  const out = {};
  const add = (c, v) => (out[c] = (out[c] ?? 0) + v);
  for (const e of db.expenses) {
    if (e.groupId !== gid || e.deleted) continue;
    for (const p of e.payers) if (p.m === mid) add(e.currency, p.a);
    for (const s of e.shares) if (s.m === mid) add(e.currency, -s.a);
  }
  for (const p of db.payments) {
    if (p.groupId !== gid || p.deleted) continue;
    if (p.from === mid) add(p.currency, p.amount);
    if (p.to === mid) add(p.currency, -p.amount);
  }
  for (const c of Object.keys(out)) if (!out[c]) delete out[c];
  return out;
}

function memberView(m, meId) {
  const u = m.userId ? db.users.find((x) => x.id === m.userId) : null;
  return {
    id: m.id,
    name: u ? u.name : m.name,
    upi: (u ? u.upi : m.upi) ?? '',
    whatsapp: u?.whatsapp ?? '',
    linked: !!u,
    removed: m.removed,
    isMe: m.id === meId,
    canNudge: !!u && !m.removed && !m.muted && switchOn('push') && switchOn('remind') && pushKinds(u.id).includes('remind') && db.pushSubs.some((s) => s.userId === u.id),
  };
}

const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id);

function groupState(group, meId, uid) {
  const gid = group.id;
  return {
    group: {
      id: gid,
      name: group.name,
      emoji: group.emoji,
      currency: group.currency,
      rates: { ...group.rates },
      inviteToken: group.inviteToken,
      isOwner: group.ownerId === uid,
      version: group.version,
      seq: group.seq,
      features: groupFeatures(group),
      tripStart: group.tripStart,
      tripEnd: group.tripEnd,
      budget: structuredClone(group.budget),
      kittyHolder: group.kittyHolder,
      closedAt: group.closedAt,
      muted: !!db.members.find((m) => m.id === meId)?.muted,
    },
    meId,
    appOff: switchedOff(),
    members: db.members.filter((m) => m.groupId === gid).map((m) => memberView(m, meId)),
    expenses: db.expenses
      .filter((e) => e.groupId === gid && !e.deleted)
      .sort(byDateDesc)
      .map(({ groupId, deleted, clientId, ...e }) => ({
        ...e,
        payers: [...e.payers].sort((a, b) => a.m - b.m),
        shares: [...e.shares].sort((a, b) => a.m - b.m),
      })),
    later: db.later
      .filter((l) => l.groupId === gid)
      .sort((a, b) => (a.due === null) - (b.due === null) || (a.due < b.due ? -1 : a.due > b.due ? 1 : a.id - b.id))
      .map(({ groupId, ...l }) => l),
    categories: db.categories.filter((c) => c.groupId === gid).map((c) => ({ id: `c${c.id}`, name: c.name, emoji: c.emoji, by: c.by })),
    mine: {
      notes: Object.fromEntries(db.expenseNotes.filter((n) => n.m === meId && db.expenses.some((e) => e.id === n.expenseId && e.groupId === gid && !e.deleted)).map((n) => [n.expenseId, n.note])),
      budget: db.members.find((m) => m.id === meId)?.myBudget ?? 0,
      expenses: db.privates
        .filter((p) => p.groupId === gid && p.by === meId)
        .sort(byDateDesc)
        .map(({ groupId, by, clientId, ...p }) => p),
    },
    payments: db.payments
      .filter((p) => p.groupId === gid && !p.deleted)
      .sort(byDateDesc)
      .map(({ groupId, deleted, clientId, ...p }) => p),
    notes: db.notes
      .filter((n) => n.groupId === gid)
      .sort((a, b) => b.pinned - a.pinned || b.id - a.id)
      .map(({ groupId, tags, ...n }) => ({ ...n, mentions: tags.map((t) => t.m).sort((a, b) => a - b) })),
    contacts: db.contacts
      .filter((c) => c.groupId === gid)
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || a.id - b.id)
      .map(({ groupId, ...c }) => c),
    checklist: db.checklist
      .filter((c) => c.groupId === gid)
      .sort((a, b) => a.id - b.id)
      .map(({ id, text, kind, assignee, done, doneBy, by }) => ({ id, text, kind, assignee, done, doneBy, by })),
    food: db.food
      .filter((f) => f.groupId === gid)
      .sort((a, b) => a.id - b.id)
      .map(({ id, dish, place, link, done, doneBy, version, by }) => ({ id, dish, place, link, done, doneBy, version, by })),
    plan: db.plan
      .filter((p) => p.groupId === gid)
      .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.time < b.time ? -1 : a.time > b.time ? 1 : a.id - b.id))
      .map(({ id, day, time, title, place, contactId, details, version, by }) => ({ id, day, time, title, place, contactId, details, version, by })),
    polls: db.polls
      .filter((p) => p.groupId === gid)
      .sort((a, b) => b.id - a.id)
      .map(({ groupId, votes, ...p }) => ({
        ...p,
        options: [...p.options],
        votes: p.options.map((_, c) => votes.filter((v) => v.c === c).map((v) => v.m).sort((x, y) => x - y)),
      })),
    docs: db.docs
      .filter((d) => d.groupId === gid && (!d.private || d.by === meId))
      .sort((a, b) => a.id - b.id)
      .map(({ id, title, kind, from, to, time, planId, private: priv, mime, size, done, doneBy, version, by, createdAt }) => {
        const ticked = done && switchOn('doc_done'); // switched off: nothing is struck out with no way back
        return { id, title, kind, from, to, time, planId, private: priv, mime, size, done: ticked, doneBy: ticked ? doneBy : null, version, by, createdAt };
      }),
    activity: db.activity
      .filter((a) => a.groupId === gid)
      .sort((a, b) => b.id - a.id)
      .slice(0, ACTIVITY_LIMIT)
      .map(({ groupId, ...a }) => a),
  };
}

function checkPeople(list, key, allowed, what) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map((row) => {
    const m = row?.m;
    if (!Number.isInteger(m) || !allowed.includes(m) || seen.has(m)) fail(`Please check who ${what}`);
    seen.add(m);
    return { m, [key]: row[key] ?? null };
  });
}

function findNote(group, id) {
  const note = db.notes.find((n) => n.id === Number(id) && n.groupId === group.id);
  if (!note) fail('This note was deleted by someone else', 409);
  return note;
}

/** Notes are changed by whoever added them, the group's creator or the system admin. */
function checkNoteChange(note, group, me, uid, version, what = 'note') {
  if (note.by !== me && group.ownerId !== uid && me !== ADMIN_MEMBER) {
    fail(`Only the person who added this ${what} or the group creator can change it`, 403);
  }
  if (note.version !== Number(version ?? 0)) fail(`Someone else just changed this ${what}. Close it to see their version.`, 409);
}

function findContact(group, id) {
  const contact = db.contacts.find((c) => c.id === Number(id) && c.groupId === group.id);
  if (!contact) fail('This contact was deleted by someone else', 409);
  return contact;
}

/** A phone number as typed ("+91 98450 12345"): digits with spaces, dashes, dots or brackets. */
function cleanPhone(value, required) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!s) {
    if (required) fail('Please enter a phone number');
    return '';
  }
  const digits = s.replace(/\D/g, '').length;
  if (!/^\+?[\d\s().-]{6,23}$/.test(s) || digits < 6 || digits > 15) fail('Please check the phone number');
  return s;
}

/**
 * Sets who a note tags. People already tagged keep their seen state, so an edit only notifies the newly
 * tagged; whoever does the tagging is never notified about themselves.
 */
/** Returns the member ids that are newly tagged. */
function saveMentions(note, ids, me) {
  const active = memberIds(note.groupId, true);
  const wanted = [...new Set(Array.isArray(ids) ? ids : [])];
  note.tags = note.tags.filter((t) => wanted.includes(t.m));
  const added = [];
  for (const m of wanted) {
    if (active.includes(m) && !note.tags.some((t) => t.m === m)) {
      note.tags.push({ m, by: me, at: now(), seen: m === me });
      added.push(m);
    }
  }
  return added;
}

// ---------- notifications (mirrors spliteasy/public/api/push.php; "sending" only records them) ----------

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const vapid = (() => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { privateKey, public: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]) };
})();
function pushEncrypt(plain, uaPublic, authSecret) {
  const ecdh = createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const secret = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const ikm = Buffer.from(hkdfSync('sha256', secret, authSecret, Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]), 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(plain), Buffer.from([2])])), c.final()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([65]), asPublic, body, c.getAuthTag()]);
}
function vapidHeader(endpoint, ttl = 43200) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: now() + ttl, sub: 'mailto:noreply@ranjithkumarmadhavan.com' }));
  const sig = sign('sha256', Buffer.from(`${head}.${claims}`), { key: vapid.privateKey, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${b64u(vapid.public)}`;
}
function pushEndpointOk(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.port) return false;
  return PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)) || u.hostname.endsWith('.push.apple.com');
}
const pushKinds = (userId) => db.pushPrefs.get(userId)?.kinds ?? PUSH_DEFAULT_KINDS;
function pushQueue(userIds, kind, message) {
  if (!switchOn('push')) return 0;
  let count = 0;
  for (const u of new Set(userIds)) {
    if (!pushKinds(u).includes(kind)) continue;
    for (const s of db.pushSubs.filter((x) => x.userId === u)) {
      db.pushLog.push({ userId: u, endpoint: s.endpoint, kind, payload: message, at: now() });
      count++;
    }
  }
  return count;
}
function pushNotify(group, memberIdList, actor, actorUid, kind, message) {
  let count = 0;
  for (const m of db.members.filter((x) => x.groupId === group.id && memberIdList.includes(x.id) && x.id !== actor && !x.removed && !x.muted && x.userId && x.userId !== actorUid)) {
    const msg = typeof message === 'function' ? message(m.id) : message;
    if (!msg) continue;
    count += pushQueue([m.userId], kind, { ...msg, tag: msg.tag ?? `g${group.id}`, title: msg.title ?? `${group.emoji} ${group.name}`.trim() });
  }
  return count;
}
function memberName(id) {
  if (id === ADMIN_MEMBER) return 'System admin';
  const m = db.members.find((x) => x.id === id);
  if (!m) return 'Someone';
  return m.userId ? db.users.find((u) => u.id === m.userId)?.name ?? m.name : m.name;
}
const money = (amount, cur) => formatMoney(amount, cur);
/** 8 AM "tickets needed today" (the PHP runs this from cron.php). `force` skips the clock check for testing. */
function pushMorning(force = false) {
  const lastSub = new Map();
  for (const s of db.pushSubs) lastSub.set(s.userId, s);
  for (const [uid, s] of lastSub) {
    const kinds = pushKinds(uid);
    if (!kinds.includes('tickets') && !kinds.includes('money')) continue;
    const tz = s.tz || 'Asia/Kolkata';
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
    const hour = Number(parts.hour);
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    if (!force && (hour < 8 || hour >= 12)) continue;
    const prefs = db.pushPrefs.get(uid) ?? { kinds: [...pushKinds(uid)], morningSent: null };
    if (prefs.morningSent === day) continue;
    db.pushPrefs.set(uid, { ...prefs, morningSent: day });
    for (const m of db.members.filter((x) => x.userId === uid && !x.removed && !x.muted)) {
      const g = db.groups.find((x) => x.id === m.groupId);
      if (!g || g.closedAt) continue;
      for (const l of kinds.includes('money') && switchOn('later') ? db.later.filter((x) => x.groupId === g.id && x.due === day) : []) {
        const left = l.total - laterPaid(l.id);
        if (left <= 0 || !db.expenses.some((e) => e.laterId === l.id && !e.deleted && e.shares.some((x) => x.m === m.id && x.a > 0))) continue;
        pushQueue([uid], 'money', { title: `⏳ Due today · ${`${g.emoji} ${g.name}`.trim()}`, body: `${l.title}: ${money(left, l.currency)} left to pay`, url: `/spliteasy/g/${g.id}`, tag: `later-${l.id}-${day}` });
      }
      if (!kinds.includes('tickets') || !g.features.includes('docs')) continue;
      const list = db.docs
        .filter((d) => d.groupId === g.id && d.from && d.from <= day && d.to >= day && (!d.private || d.by === m.id) && (!d.done || !switchOn('doc_done')))
        .sort((a, b) => (a.time === '') - (b.time === '') || (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id - b.id))
        .slice(0, 6);
      if (!list.length) continue;
      pushQueue([uid], 'tickets', {
        title: `🎫 Needed today · ${`${g.emoji} ${g.name}`.trim()}`,
        body: list.map((d) => d.title + (d.time && d.from === day ? ` (${d.time})` : '')).join(', '),
        url: `/spliteasy/g/${g.id}?tab=trip&view=docs`,
        tag: `docs-${g.id}-${day}`,
      });
    }
  }
}

const switchedOff = () => SWITCHES.filter((f) => db.switchesOff.has(f));
const switchOn = (name) => !db.switchesOff.has(name);
const requireSwitch = (name) => {
  if (!switchOn(name)) fail('This feature is turned off for now.', 403);
};
/** The trip tools a group has turned on and that aren't switched off for everyone. */
const groupFeatures = (g) => FEATURES.filter((f) => g.features.includes(f) && switchOn(f));
const clientId = (v) => {
  const s = String(v ?? '').toLowerCase();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : null;
};
/** Money still in the kitty: what was put in minus what was spent from it (group currency). */
function kittyLeft(group) {
  const live = (x) => x.groupId === group.id && !x.deleted && x.currency === group.currency;
  const put = db.payments.filter((p) => live(p) && p.kind === 'kitty_in').reduce((s, p) => s + p.amount, 0);
  return put - db.expenses.filter((e) => live(e) && e.kitty).reduce((s, e) => s + e.amount, 0);
}
const optionalDate = (v) => (String(v ?? '').trim() === '' ? null : validDate(String(v).trim()));
function validTime(v) {
  const s = String(v ?? '').trim();
  if (s !== '' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) fail('Please check the time');
  return s;
}
function longText(v, max, what) {
  const s = String(v ?? '').replace(/\r\n?/g, '\n').trim();
  if (s.length > max) fail(`${what} can be at most ${max} characters`);
  return s;
}
/** Polls are closed or deleted by whoever made them, the group's creator or the system admin. */
function checkManager(row, group, me, uid, what) {
  if (row.by !== me && group.ownerId !== uid && me !== ADMIN_MEMBER) fail(`Only the person who made this ${what} or the group creator can do that`, 403);
}
function findRow(table, group, id, gone) {
  const row = db[table].find((x) => x.id === Number(id) && x.groupId === group.id);
  if (!row) fail(gone, 409);
  return row;
}

/** A web address, or '' when left empty. Nothing but http(s) is accepted. */
function webLink(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s === '') return '';
  if (s.length > 1000 || !/^https?:\/\/[^\s<>"]+$/i.test(s) || !URL.canParse(s)) fail('Please check the link. Copy it from Google Maps → Share.');
  return s;
}

/** A document the caller may see: someone else's private one answers like a deleted one. */
function findDoc(group, me, id, gone) {
  const row = findRow('docs', group, id, gone);
  if (row.private && row.by !== me) fail(gone, 409);
  return row;
}
function checkDocChange(row, group, me, uid) {
  if (row.by !== me && (row.private || (group.ownerId !== uid && me !== ADMIN_MEMBER))) fail('Only the person who added this or the group creator can change it', 403);
}
/** Checks an uploaded file; the PHP also re-saves photos as JPEG, which the mock skips. */
function storeDocFile(file) {
  const data = typeof file?.data === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(file.data) ? Buffer.from(file.data, 'base64') : null;
  if (!data?.length) fail('Please choose a photo or PDF');
  if (data.length > DOC_BYTES) fail('That file is too big. The limit is 10 MB.');
  const head = data.subarray(0, 12);
  const mime = head.subarray(0, 5).toString('latin1') === '%PDF-' ? 'application/pdf'
    : head[0] === 0xff && head[1] === 0xd8 ? 'image/jpeg'
    : head.subarray(1, 4).toString('latin1') === 'PNG' ? 'image/png'
    : head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
    : null;
  if (!mime) fail('Only photos (JPG, PNG) and PDFs can be added');
  const name = randomBytes(16).toString('hex') + (mime === 'application/pdf' ? '.pdf' : '.jpg');
  db.files.set(name, data);
  return [name, mime, data.length];
}

function spliteasy(body, ctx) {
  const user = requireUser(ctx);
  const uid = user.id;
  const action = String(body.action ?? '');
  if (ACTION_SWITCH[action]) requireSwitch(ACTION_SWITCH[action]);

  switch (action) {
    case 'groups': {
      const mine = db.members.filter((m) => m.userId === uid && !m.removed);
      const groups = mine
        .map((m) => {
          const g = db.groups.find((x) => x.id === m.groupId);
          return {
            id: g.id,
            name: g.name,
            emoji: g.emoji,
            currency: g.currency,
            members: memberIds(g.id, true).length,
            updatedAt: g.updatedAt,
            closedAt: g.closedAt,
            net: memberNet(g.id, m.id),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      return { groups, appOff: switchedOff() };
    }

    case 'create_group': {
      const name = cleanText(body.name, 60);
      const currency = cleanCurrency(body.currency) || user.currency;
      if (!name) fail('Please name the group');
      const guests = (Array.isArray(body.guests) ? body.guests : []).map((n) => cleanText(n, 60)).filter(Boolean);
      if (guests.length > 50) fail("That's a lot of people. Add at most 50 at once.");
      const g = {
        id: nextId('groups'),
        name,
        emoji: validEmoji(body.emoji),
        currency,
        rates: {},
        inviteToken: token(16),
        ownerId: uid,
        version: 1,
        seq: 0,
        features: [],
        tripStart: null,
        tripEnd: null,
        budget: {},
        kittyHolder: null,
        closedAt: 0,
        updatedAt: now(),
      };
      db.groups.push(g);
      const me = { id: nextId('members'), groupId: g.id, userId: uid, name: user.name, upi: null, removed: false };
      db.members.push(me);
      for (const n of guests) {
        db.members.push({ id: nextId('members'), groupId: g.id, userId: null, name: n, upi: null, removed: false });
      }
      logActivity(g.id, me.id, { type: 'group_create', name });
      return { groupId: g.id };
    }

    case 'group': {
      const [group, me] = membership(Number(body.id), uid);
      if (body.since !== undefined && Number(body.since) === group.version) return { unchanged: true, appOff: switchedOff() };
      return groupState(group, me, uid);
    }

    case 'update_group': {
      const [group, me] = membership(Number(body.id), uid);
      const name = 'name' in body ? cleanText(body.name, 60) : group.name;
      const currency = 'currency' in body ? cleanCurrency(body.currency) : group.currency;
      if (!name) fail('Please name the group');
      if (!currency) fail('Unknown currency');
      let rates = group.rates;
      if ('rates' in body) {
        rates = {};
        for (const [c, r] of Object.entries(body.rates ?? {})) {
          const cur = cleanCurrency(c);
          const rate = String(r ?? '').trim();
          if (!cur || cur === currency || rate === '') continue;
          if (!/^\d{1,9}(\.\d{1,8})?$/.test(rate) || !(Number(rate) > 0)) fail(`Please check the rate for ${cur}`);
          rates[cur] = rate;
        }
      }
      Object.assign(group, { name, currency, rates, emoji: validEmoji(body.emoji ?? group.emoji) });
      logActivity(group.id, me, { type: 'group_update', name });
      bump(group);
      return { ok: true };
    }

    case 'delete_group': {
      const [group] = membership(Number(body.id), uid);
      if (group.ownerId !== uid) fail('Only the person who created the group can delete it', 403);
      for (const d of db.docs.filter((x) => x.groupId === group.id)) db.files.delete(d.file);
      for (const k of ['members', 'expenses', 'later', 'categories', 'privates', 'payments', 'notes', 'contacts', 'checklist', 'food', 'plan', 'polls', 'docs', 'activity']) db[k] = db[k].filter((x) => x.groupId !== group.id);
      db.groups = db.groups.filter((g) => g !== group);
      return { ok: true };
    }

    case 'reset_invite': {
      const [group, me] = membership(Number(body.id), uid);
      group.inviteToken = token(16);
      logActivity(group.id, me, { type: 'invite_reset' });
      bump(group);
      return { ok: true };
    }

    case 'add_member': {
      const [group, me] = membership(Number(body.groupId), uid);
      const name = cleanText(body.name, 60);
      const upi = cleanUpi(body.upi);
      if (!name) fail('Please enter a name');
      if (upi === null) fail("That UPI ID doesn't look right (example: name@okaxis)");
      const m = { id: nextId('members'), groupId: group.id, userId: null, name, upi: upi || null, removed: false };
      db.members.push(m);
      logActivity(group.id, me, { type: 'member_add', name });
      bump(group);
      return { memberId: m.id };
    }

    case 'update_member': {
      const [group] = membership(Number(body.groupId), uid);
      const m = db.members.find((x) => x.id === Number(body.memberId) && x.groupId === group.id);
      if (!m) fail('Member not found', 404);
      if (m.userId !== null) fail('People with an account edit their own name and UPI ID in their profile');
      const name = cleanText(body.name ?? m.name, 60);
      const upi = cleanUpi(body.upi ?? m.upi ?? '');
      if (!name) fail('Please enter a name');
      if (upi === null) fail("That UPI ID doesn't look right (example: name@okaxis)");
      Object.assign(m, { name, upi: upi || null });
      bump(group);
      return { ok: true };
    }

    case 'remove_member': {
      const [group, me] = membership(Number(body.groupId), uid);
      const m = db.members.find((x) => x.id === Number(body.memberId) && x.groupId === group.id && !x.removed);
      if (!m) fail('Member not found', 404);
      const display = memberView(m, me).name;
      if (m.userId === group.ownerId) fail("The group creator can't be removed");
      if (Object.keys(memberNet(group.id, m.id)).length) fail(`${display} still has an unsettled balance. Settle up first.`);
      m.removed = true;
      logActivity(group.id, me, { type: 'member_remove', name: display });
      bump(group);
      return { ok: true };
    }

    case 'save_expense': {
      const [group, me] = membership(Number(body.groupId), uid);
      const gid = group.id;
      const desc = cleanText(body.desc, 80);
      const currency = cleanCurrency(body.currency);
      const amount = validAmount(body.amount);
      const date = validDate(body.date);
      const category = cleanCategory(gid, body.category);
      const type = String(body.splitType ?? '');
      if (!desc) fail('Please add a description');
      if (!currency) fail('Unknown currency');
      const kitty = !!body.kitty;
      if (kitty) requireSwitch('kitty');

      const id = Number(body.id ?? 0);
      const cid = id ? null : clientId(body.clientId);
      if (cid) {
        // Sent again after a dropped connection: it's already saved.
        const saved = db.expenses.find((e) => e.groupId === gid && e.clientId === cid);
        if (saved) return { expenseId: saved.id };
      }
      let existing = null;
      if (id) {
        existing = db.expenses.find((e) => e.id === id && e.groupId === gid && !e.deleted);
        if (!existing) fail('This expense was deleted by someone else', 409);
        if (existing.version !== Number(body.version ?? 0)) {
          fail('Someone else just changed this expense. Reload to see their changes.', 409);
        }
      }
      const allowed = memberIds(gid, !existing);
      const payers = checkPeople(body.payers, 'a', allowed, 'paid');
      if (!payers.length) fail('Please choose who paid');
      for (const p of payers) if (!Number.isInteger(p.a) || p.a <= 0) fail('Each payer needs an amount');
      if (payers.reduce((s, p) => s + p.a, 0) !== amount) fail('What each person paid must add up to the total');
      if (kitty) {
        if (group.kittyHolder === null) fail('Choose who holds the kitty first');
        // An older kitty expense stays with whoever held the kitty back then.
        const holders = [group.kittyHolder, ...(existing?.kitty ? existing.payers.map((p) => p.m) : [])];
        if (payers.length !== 1 || !holders.includes(payers[0].m)) fail('A kitty expense is paid by the kitty holder');
        if (currency !== group.currency) fail(`The kitty is kept in ${group.currency}`);
      }
      const split = checkPeople(body.split, 'w', allowed, 'this is split with');
      const seq = existing ? existing.seq : group.seq;
      let shares;
      try {
        shares = allocate(amount, type, split, seq);
      } catch (e) {
        fail(e.message);
      }

      const t = now();
      const note = 'note' in body && switchOn('expense_notes') ? longText(body.note, EXPENSE_NOTE_MAX, 'A note') : (existing?.note ?? '');
      const inBudget = 'inBudget' in body ? !!body.inBudget : (existing?.inBudget ?? true);
      // Part paid now, the rest later: a new pay-later item, or a payment towards one.
      const wanted = existing ? existing.laterId : (body.laterId ?? null);
      const laterRow = wanted === null ? null : db.later.find((l) => l.id === Number(wanted) && l.groupId === gid);
      if (laterRow && !existing) requireSwitch('later');
      if (laterRow && laterRow.currency !== currency) fail(`This is part of a pay-later item kept in ${laterRow.currency}`);
      let laterId = laterRow?.id ?? null;
      let rest = 0;
      if (!laterRow && body.later && typeof body.later === 'object') {
        requireSwitch('later');
        const full = laterTotal(body.later.total, amount);
        const due = optionalDate(body.later.due);
        laterId = nextId('later');
        db.later.push({ id: laterId, groupId: gid, title: desc, currency, total: full, due, version: 1, by: me });
        rest = full - amount;
      }
      const myNote = 'myNote' in body && me !== ADMIN_MEMBER && switchOn('expense_notes') ? longText(body.myNote, EXPENSE_NOTE_MAX, 'A note') : null;
      const fields = { desc, currency, amount, date, category, note, splitType: type, kitty, inBudget, laterId, payers, shares, updatedBy: me, updatedAt: t };
      let eid;
      if (existing) {
        Object.assign(existing, fields, { version: existing.version + 1 });
        eid = existing.id;
      } else {
        eid = nextId('expenses');
        db.expenses.push({ id: eid, groupId: gid, seq, version: 1, clientId: cid, createdBy: me, createdAt: t, deleted: false, ...fields });
        group.seq += 1;
      }
      if (myNote !== null) saveMyNote(eid, me, myNote);
      logActivity(gid, me, { type: existing ? 'expense_edit' : 'expense_add', desc, currency, amount, ...(rest ? { rest } : {}) });
      bump(group);
      if (!existing) {
        const paid = Object.fromEntries(payers.map((p) => [p.m, p.a]));
        const owe = Object.fromEntries(shares.filter((x) => x.a > 0).map((x) => [x.m, x.a]));
        const who = memberName(me);
        pushNotify(group, [...payers.map((p) => p.m), ...Object.keys(owe).map(Number)], me, uid, 'money', (m) => {
          const parts = [];
          if (owe[m]) parts.push(`your share ${money(owe[m], currency)}`);
          if (paid[m] && !kitty) parts.push(`you paid ${money(paid[m], currency)}`);
          return { body: `${who} added “${desc}” ${money(amount, currency)}${kitty ? ' from the kitty' : ''}${parts.length ? ` · ${parts.join(' · ')}` : ''}`, url: `/spliteasy/g/${gid}` };
        });
      }
      return { expenseId: eid };
    }

    case 'delete_expense': {
      const [group, me] = membership(Number(body.groupId), uid);
      const e = db.expenses.find((x) => x.id === Number(body.id) && x.groupId === group.id && !x.deleted);
      if (!e) fail('This expense was already deleted', 409);
      if (e.version !== Number(body.version ?? 0)) fail('Someone else just changed this expense. Reload to see their changes.', 409);
      Object.assign(e, { deleted: true, updatedBy: me, updatedAt: now() });
      db.expenseNotes = db.expenseNotes.filter((n) => n.expenseId !== e.id);
      // The last payment towards a pay-later item takes the item with it.
      if (e.laterId !== null && !db.expenses.some((x) => x.laterId === e.laterId && !x.deleted)) db.later = db.later.filter((l) => l.id !== e.laterId);
      logActivity(group.id, me, { type: 'expense_delete', desc: e.desc, currency: e.currency, amount: e.amount });
      bump(group);
      return { ok: true };
    }

    case 'save_my_note': {
      const [group, me] = membership(Number(body.groupId), uid);
      if (me === ADMIN_MEMBER) fail('Only members can keep private notes here', 403);
      const e = db.expenses.find((x) => x.id === Number(body.id) && x.groupId === group.id && !x.deleted);
      if (!e) fail('This expense was deleted', 404);
      saveMyNote(e.id, me, longText(body.note, EXPENSE_NOTE_MAX, 'A note'));
      bumpQuiet(group);
      return { ok: true };
    }

    case 'save_category': {
      const [group, me] = membership(Number(body.groupId), uid);
      const name = cleanText(body.name, 24);
      if (!name) fail('Please name the category');
      const emoji = String(body.emoji ?? '').trim() ? validEmoji(body.emoji) : '🏷️';
      let id = Number(String(body.id ?? '').replace(/^c/, '')) || 0;
      const row = id ? findRow('categories', group, id, 'This category was already deleted') : null;
      const all = db.categories.filter((c) => c.groupId === group.id);
      if ([...CATEGORIES, ...all.filter((c) => c.id !== id).map((c) => c.name.toLowerCase())].includes(name.toLowerCase())) fail('There is already a category with that name');
      if (row) {
        logActivity(group.id, me, { type: 'category_edit', name, emoji, was: row.name });
        Object.assign(row, { name, emoji });
      } else {
        if (all.length >= CATEGORIES_MAX) fail(`A group can have at most ${CATEGORIES_MAX} categories of its own`);
        id = nextId('categories');
        db.categories.push({ id, groupId: group.id, name, emoji, by: me });
        logActivity(group.id, me, { type: 'category_add', name, emoji });
      }
      bump(group);
      return { categoryId: `c${id}` };
    }

    case 'delete_category': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('categories', group, Number(String(body.id ?? '').replace(/^c/, '')), 'This category was already deleted');
      const cat = `c${row.id}`;
      for (const x of [...db.expenses, ...db.privates]) if (x.groupId === group.id && x.category === cat) x.category = '';
      const { [cat]: _, ...cats } = group.budget.cats ?? {};
      const skip = (group.budget.skip ?? []).filter((c) => c !== cat);
      if (group.budget.cats) group.budget = { total: group.budget.total, cats, ...(skip.length ? { skip } : {}) };
      db.categories = db.categories.filter((c) => c !== row);
      logActivity(group.id, me, { type: 'category_delete', name: row.name, emoji: row.emoji });
      bump(group);
      return { ok: true };
    }

    case 'save_later': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('later', group, body.id, 'This was already removed from Pay later');
      if (row.version !== Number(body.version ?? 0)) fail('Someone else just changed this. Close it to see their version.', 409);
      const title = cleanText(body.title, 80);
      if (!title) fail('Please add a name');
      const total = laterTotal(body.total, laterPaid(row.id));
      const due = optionalDate(body.due);
      Object.assign(row, { title, total, due, version: row.version + 1 });
      logActivity(group.id, me, { type: 'later_edit', desc: title, currency: row.currency, amount: total });
      bump(group);
      return { ok: true };
    }

    case 'delete_later': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('later', group, body.id, 'This was already removed from Pay later');
      const rest = Math.max(0, row.total - laterPaid(row.id));
      for (const e of db.expenses) if (e.laterId === row.id) e.laterId = null;
      db.later = db.later.filter((l) => l !== row);
      logActivity(group.id, me, { type: 'later_delete', desc: row.title, currency: row.currency, amount: rest });
      bump(group);
      return { ok: true };
    }

    case 'save_private': {
      const [group, me] = membership(Number(body.groupId), uid);
      if (me === ADMIN_MEMBER) fail('Only members can keep private expenses here', 403);
      const fields = {
        desc: cleanText(body.desc, 80),
        currency: cleanCurrency(body.currency),
        amount: validAmount(body.amount),
        date: validDate(body.date),
        category: cleanCategory(group.id, body.category),
      };
      if ('note' in body && switchOn('expense_notes')) fields.note = longText(body.note, EXPENSE_NOTE_MAX, 'A note');
      if (!fields.desc) fail('Please add a description');
      if (!fields.currency) fail('Unknown currency');
      let id = Number(body.id ?? 0);
      if (id) {
        const row = db.privates.find((p) => p.id === id && p.groupId === group.id && p.by === me);
        if (!row) fail('This expense no longer exists', 404);
        Object.assign(row, fields);
      } else {
        const cid = clientId(body.clientId);
        const saved = cid && db.privates.find((p) => p.groupId === group.id && p.by === me && p.clientId === cid);
        if (saved) return { privateId: saved.id };
        if (db.privates.filter((p) => p.by === me).length >= PRIVATE_MAX) fail('You have too many private expenses here. Delete some old ones first.');
        id = nextId('privates');
        db.privates.push({ id, groupId: group.id, by: me, clientId: cid, createdAt: now(), note: '', ...fields });
      }
      bumpQuiet(group);
      return { privateId: id };
    }

    case 'delete_private': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = db.privates.find((p) => p.id === Number(body.id) && p.groupId === group.id && p.by === me);
      if (!row) fail('This expense was already deleted', 404);
      db.privates = db.privates.filter((p) => p !== row);
      bumpQuiet(group);
      return { ok: true };
    }

    case 'my_budget': {
      const [group, me] = membership(Number(body.groupId), uid);
      if (me === ADMIN_MEMBER) fail('Only members can set a personal budget here', 403);
      if (!Number.isInteger(body.amount) || body.amount < 0 || body.amount > MAX_AMOUNT) fail('Please check the budget');
      db.members.find((m) => m.id === me).myBudget = body.amount;
      bumpQuiet(group);
      return { ok: true };
    }

    case 'save_payment': {
      const [group, me] = membership(Number(body.groupId), uid);
      const cid = clientId(body.clientId);
      if (cid) {
        const saved = db.payments.find((p) => p.groupId === group.id && p.clientId === cid);
        if (saved) return { paymentId: saved.id };
      }
      const kind = String(body.kind ?? '');
      if (!['', 'kitty_in'].includes(kind)) fail('Unknown kind of payment');
      if (kind === 'kitty_in') requireSwitch('kitty');
      const active = memberIds(group.id, true);
      const { from, to } = body;
      // Money into the kitty goes to its holder, who may also be putting in their own share.
      if (!Number.isInteger(from) || !Number.isInteger(to) || !active.includes(from) || !active.includes(to) || (from === to && kind === '')) {
        fail('Please choose who paid whom');
      }
      const currency = cleanCurrency(body.currency);
      if (!currency) fail('Unknown currency');
      if (kind === 'kitty_in') {
        if (group.kittyHolder === null || to !== group.kittyHolder) fail('Money for the kitty goes to the kitty holder');
        if (currency !== group.currency) fail(`The kitty is kept in ${group.currency}`);
      }
      const amount = validAmount(body.amount);
      const date = validDate(body.date);
      const note = cleanText(body.note, 80);
      const p = { id: nextId('payments'), groupId: group.id, from, to, currency, amount, date, note, kind, clientId: cid, createdBy: me, createdAt: now(), deleted: false };
      db.payments.push(p);
      logActivity(group.id, me, { type: 'payment_add', kind, from, to, currency, amount });
      bump(group);
      const [who, fromName, toName, amt] = [memberName(me), memberName(from), memberName(to), money(amount, currency)];
      pushNotify(group, [from, to], me, uid, 'money', (m) => {
        const url = `/spliteasy/g/${group.id}?tab=balances`;
        if (kind === 'kitty_in') {
          if (m === to && m !== from) return { body: `${fromName} put ${amt} in the kitty`, url };
          return m === from ? { body: `${who} recorded ${amt} from you into the kitty`, url } : null;
        }
        if (m === to) return { body: me === from ? `${fromName} paid you ${amt}` : `${who} recorded that ${fromName} paid you ${amt}`, url };
        return { body: me === to ? `${toName} recorded that you paid them ${amt}` : `${who} recorded that you paid ${toName} ${amt}`, url };
      });
      return { paymentId: p.id };
    }

    case 'delete_payment': {
      const [group, me] = membership(Number(body.groupId), uid);
      const p = db.payments.find((x) => x.id === Number(body.id) && x.groupId === group.id && !x.deleted);
      if (!p) fail('This payment was already deleted', 409);
      p.deleted = true;
      logActivity(group.id, me, { type: 'payment_delete', kind: p.kind, from: p.from, to: p.to, currency: p.currency, amount: p.amount });
      bump(group);
      return { ok: true };
    }

    case 'save_note': {
      const [group, me] = membership(Number(body.groupId), uid);
      const text = String(body.body ?? '').replace(/\r\n?/g, '\n').trim();
      if (!text) fail('Please write something');
      if ([...text].length > NOTE_MAX) fail(`Notes can be at most ${NOTE_MAX} characters`);
      let note;
      if (body.id) {
        note = findNote(group, body.id);
        checkNoteChange(note, group, me, uid, body.version);
        Object.assign(note, { body: text, version: note.version + 1, updatedAt: now() });
      } else {
        if (db.notes.filter((n) => n.groupId === group.id).length >= NOTES_PER_GROUP) {
          fail('This group is full of notes. Delete some old ones first.');
        }
        note = { id: nextId('notes'), groupId: group.id, body: text, pinned: !!body.pinned, version: 1, by: me, createdAt: now(), updatedAt: now(), tags: [] };
        db.notes.push(note);
      }
      const tagged = saveMentions(note, body.mentions, me);
      logActivity(group.id, me, { type: body.id ? 'note_edit' : 'note_add' });
      bump(group);
      if (tagged.length) {
        const flat = text.replace(/\s+/gu, ' ');
        const snippet = [...flat].length > 120 ? `${[...flat].slice(0, 119).join('')}…` : flat;
        const who = /(^|[^\p{L}\p{N}])@(all|everyone)(?![\p{L}\p{N}])/iu.test(text) ? 'everyone' : 'you';
        pushNotify(group, tagged, me, uid, 'tags', { body: `${memberName(me)} tagged ${who} in a note: “${snippet}”`, url: `/spliteasy/g/${group.id}?tab=notes&note=${note.id}`, tag: `note-${note.id}` });
      }
      return { ok: true };
    }

    case 'pin_note': {
      const [group, me] = membership(Number(body.groupId), uid);
      const note = findNote(group, body.id);
      if (note.pinned !== !!body.pinned) {
        note.pinned = !!body.pinned;
        logActivity(group.id, me, { type: note.pinned ? 'note_pin' : 'note_unpin' });
        bump(group);
      }
      return { ok: true };
    }

    case 'delete_note': {
      const [group, me] = membership(Number(body.groupId), uid);
      const note = findNote(group, body.id);
      checkNoteChange(note, group, me, uid, body.version);
      db.notes = db.notes.filter((n) => n !== note);
      logActivity(group.id, me, { type: 'note_delete' });
      bump(group);
      return { ok: true };
    }

    case 'save_contact': {
      const [group, me] = membership(Number(body.groupId), uid);
      const name = cleanText(body.name, 60);
      if (!name) fail('Please enter a name');
      const kind = CONTACT_KINDS.includes(body.kind) ? body.kind : 'other';
      const phone = cleanPhone(body.phone, true);
      const phone2 = cleanPhone(body.phone2, false);
      const info = cleanText(body.info, 200);
      if (body.id) {
        const c = findContact(group, body.id);
        checkNoteChange(c, group, me, uid, body.version, 'contact');
        Object.assign(c, { name, kind, phone, phone2, info, version: c.version + 1, updatedAt: now() });
      } else {
        if (db.contacts.filter((c) => c.groupId === group.id).length >= CONTACTS_PER_GROUP) {
          fail('This group has too many contacts. Delete some old ones first.');
        }
        db.contacts.push({ id: nextId('contacts'), groupId: group.id, name, kind, phone, phone2, info, version: 1, by: me, createdAt: now(), updatedAt: now() });
      }
      logActivity(group.id, me, { type: body.id ? 'contact_edit' : 'contact_add', name });
      bump(group);
      return { ok: true };
    }

    case 'delete_contact': {
      const [group, me] = membership(Number(body.groupId), uid);
      const c = findContact(group, body.id);
      checkNoteChange(c, group, me, uid, body.version, 'contact');
      db.contacts = db.contacts.filter((x) => x !== c);
      logActivity(group.id, me, { type: 'contact_delete', name: c.name });
      bump(group);
      return { ok: true };
    }

    // ---------- trip tools ----------

    case 'trip_settings': {
      const [group, me] = membership(Number(body.groupId), uid);
      const gid = group.id;
      const before = groupFeatures(group);
      const features = 'features' in body ? FEATURES.filter((f) => switchOn(f) && (Array.isArray(body.features) ? body.features : []).includes(f)) : before;
      // Tools switched off for everyone keep this group's own choice for when they come back.
      const kept = group.features.filter((f) => FEATURES.includes(f) && !switchOn(f));
      const start = 'tripStart' in body ? optionalDate(body.tripStart) : group.tripStart;
      const end = 'tripEnd' in body ? optionalDate(body.tripEnd) : group.tripEnd;
      if (start && end && end < start) fail("The trip can't end before it starts");
      if (start && end && (Date.parse(end) - Date.parse(start)) / 86400000 > 366) fail('A trip can be at most a year long');
      let budget = group.budget;
      if ('budget' in body) {
        const b = body.budget ?? {};
        const total = b.total ?? 0;
        if (!Number.isInteger(total) || total < 0 || total > MAX_AMOUNT) fail('Please check the budget');
        const cats = {};
        const known = [...CATEGORIES, ...ownCategories(gid)];
        for (const [c, v] of Object.entries(b.cats ?? {})) {
          if (!known.includes(c)) continue;
          if (!Number.isInteger(v) || v < 0 || v > MAX_AMOUNT) fail('Please check the category budgets');
          if (v > 0) cats[c] = v;
        }
        // Categories left out of the budget (older app versions don't send the list: keep it).
        const wantSkip = 'skip' in b ? b.skip : group.budget.skip;
        const skip = known.filter((c) => (Array.isArray(wantSkip) ? wantSkip : []).includes(c));
        budget = { total, cats, ...(skip.length ? { skip } : {}) };
        if (JSON.stringify(budget) !== JSON.stringify(group.budget)) requireSwitch('budget');
      }
      const holder = group.kittyHolder;
      let newHolder = holder;
      if ('kittyHolder' in body && body.kittyHolder !== holder) {
        const h = body.kittyHolder;
        requireSwitch('kitty');
        if (!Number.isInteger(h) || !memberIds(gid, true).includes(h)) fail('Please choose who holds the kitty');
        newHolder = h;
        const left = holder === null ? 0 : kittyLeft(group);
        if (left > 0) {
          // The old holder hands the cash over: recorded as a payment so everyone's balance stays right.
          db.payments.push({ id: nextId('payments'), groupId: gid, from: holder, to: newHolder, currency: group.currency, amount: left, date: new Date().toISOString().slice(0, 10), note: 'Kitty handed over', kind: 'kitty_move', clientId: null, createdBy: me, createdAt: now(), deleted: false });
        }
        logActivity(gid, me, { type: 'kitty_holder', holder: newHolder, from: holder, currency: group.currency, amount: left });
      }
      const on = features.filter((f) => !before.includes(f));
      const off = before.filter((f) => !features.includes(f));
      const changed = on.length || off.length || start !== group.tripStart || end !== group.tripEnd || JSON.stringify(budget) !== JSON.stringify(group.budget);
      Object.assign(group, { features: [...features, ...kept], tripStart: start, tripEnd: end, budget, kittyHolder: newHolder });
      if (changed) {
        logActivity(gid, me, { type: 'trip_tools', on, off });
      }
      bump(group);
      return { ok: true };
    }

    case 'close_group': {
      const [group, me] = membership(Number(body.id), uid);
      if (body.closed) requireSwitch('close');
      // Only the shared documents they saw listed and may delete anyway; "Only me" ones are never touched.
      let gone = [];
      if (body.closed && body.deleteDocs?.length) {
        requireSwitch('docs');
        requireSwitch('doc_done');
        gone = db.docs.filter((d) => d.groupId === group.id && !d.private && body.deleteDocs.includes(d.id) && (d.by === me || group.ownerId === uid || me === ADMIN_MEMBER));
        db.docs = db.docs.filter((d) => !gone.includes(d));
        for (const d of gone) db.files.delete(d.file);
        if (gone.length) logActivity(group.id, me, { type: 'docs_delete', count: gone.length });
      }
      group.closedAt = body.closed ? now() : 0;
      logActivity(group.id, me, { type: body.closed ? 'trip_close' : 'trip_reopen' });
      bump(group);
      return { ok: true, docsDeleted: gone.length };
    }

    case 'save_item': {
      const [group, me] = membership(Number(body.groupId), uid);
      const text = cleanText(body.text, 120);
      if (!text) fail('Please write the item');
      const kind = body.kind === 'todo' ? 'todo' : 'pack';
      const assignee = body.assignee ?? null;
      if (assignee !== null && (!Number.isInteger(assignee) || !memberIds(group.id, true).includes(assignee))) fail("Please choose who it's for");
      const id = Number(body.id ?? 0);
      let before = null;
      if (id) {
        const row = findRow('checklist', group, id, 'This item was deleted by someone else');
        before = { ...row };
        Object.assign(row, { text, kind, assignee, updatedAt: now() });
      } else {
        if (db.checklist.filter((c) => c.groupId === group.id).length >= CHECKLIST_MAX) fail('The checklist is full. Delete some done items first.');
        db.checklist.push({ id: nextId('checklist'), groupId: group.id, text, kind, assignee, done: false, doneBy: null, by: me, createdAt: now(), updatedAt: now() });
      }
      bump(group);
      if (assignee !== null && (!before || before.assignee !== assignee)) {
        pushNotify(group, [assignee], me, uid, 'items', { body: `${memberName(me)} put “${text}” on the checklist for you`, url: `/spliteasy/g/${group.id}?tab=trip&view=checklist` });
      }
      return { ok: true };
    }

    case 'toggle_item': {
      const [group, me] = membership(Number(body.groupId), uid);
      const item = findRow('checklist', group, body.id, 'This item was deleted by someone else');
      Object.assign(item, { done: !!body.done, doneBy: body.done ? me : null, updatedAt: now() });
      bump(group);
      return { ok: true };
    }

    case 'delete_item': {
      const [group] = membership(Number(body.groupId), uid);
      const item = findRow('checklist', group, body.id, 'This item was already deleted');
      db.checklist = db.checklist.filter((x) => x !== item);
      bump(group);
      return { ok: true };
    }

    case 'save_food': {
      const [group, me] = membership(Number(body.groupId), uid);
      const dish = cleanText(body.dish, 80);
      if (!dish) fail('Please write the dish');
      const place = cleanText(body.place, 100);
      const link = webLink(body.link);
      const id = Number(body.id ?? 0);
      if (id) {
        const row = findRow('food', group, id, 'This dish was deleted by someone else');
        if (row.version !== Number(body.version ?? 0)) fail('Someone else just changed this dish. Close it to see their version.', 409);
        Object.assign(row, { dish, place, link, version: row.version + 1, updatedAt: now() });
      } else {
        if (db.food.filter((f) => f.groupId === group.id).length >= FOOD_MAX) fail('The food list is full. Delete some dishes first.');
        db.food.push({ id: nextId('food'), groupId: group.id, dish, place, link, done: false, doneBy: null, version: 1, by: me, createdAt: now(), updatedAt: now() });
        logActivity(group.id, me, { type: 'food_add', dish });
      }
      bump(group);
      return { ok: true };
    }

    case 'toggle_food': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('food', group, body.id, 'This dish was deleted by someone else');
      Object.assign(row, { done: !!body.done, doneBy: body.done ? me : null, updatedAt: now() });
      bump(group);
      return { ok: true };
    }

    case 'delete_food': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('food', group, body.id, 'This dish was already deleted');
      db.food = db.food.filter((x) => x !== row);
      logActivity(group.id, me, { type: 'food_delete', dish: row.dish });
      bump(group);
      return { ok: true };
    }

    case 'save_plan': {
      const [group, me] = membership(Number(body.groupId), uid);
      const day = validDate(body.day);
      const time = validTime(body.time);
      const title = cleanText(body.title, 100);
      if (!title) fail("Please say what's planned");
      const place = cleanText(body.place, 200);
      const details = longText(body.details, 500, 'Details');
      let contactId = body.contactId ?? null;
      if (contactId !== null) contactId = db.contacts.some((c) => c.id === contactId && c.groupId === group.id) ? contactId : null;
      const id = Number(body.id ?? 0);
      if (id) {
        const row = findRow('plan', group, id, 'This plan was deleted by someone else');
        if (row.version !== Number(body.version ?? 0)) fail('Someone else just changed this plan. Close it to see their version.', 409);
        Object.assign(row, { day, time, title, place, contactId, details, version: row.version + 1, updatedAt: now() });
      } else {
        if (db.plan.filter((p) => p.groupId === group.id).length >= PLAN_MAX) fail('The plan is full. Delete some old items first.');
        db.plan.push({ id: nextId('plan'), groupId: group.id, day, time, title, place, contactId, details, version: 1, by: me, createdAt: now(), updatedAt: now() });
      }
      logActivity(group.id, me, { type: id ? 'plan_edit' : 'plan_add', title, day });
      bump(group);
      return { ok: true };
    }

    case 'delete_plan': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findRow('plan', group, body.id, 'This plan was already deleted');
      if (row.version !== Number(body.version ?? 0)) fail('Someone else just changed this plan. Close it to see their version.', 409);
      db.plan = db.plan.filter((x) => x !== row);
      for (const d of db.docs) if (d.planId === row.id) d.planId = null;
      logActivity(group.id, me, { type: 'plan_delete', title: row.title, day: row.day });
      bump(group);
      return { ok: true };
    }

    case 'create_poll': {
      const [group, me] = membership(Number(body.groupId), uid);
      const question = cleanText(body.question, 120);
      if (!question) fail('Please write the question');
      const options = [];
      for (const o of Array.isArray(body.options) ? body.options : []) {
        const t = cleanText(o, 60);
        if (t && !options.some((x) => x.toLowerCase() === t.toLowerCase())) options.push(t);
      }
      if (options.length < 2 || options.length > 6) fail('A poll needs 2 to 6 different options');
      if (db.polls.filter((p) => p.groupId === group.id).length >= POLLS_MAX) fail('This group has too many polls. Delete some old ones first.');
      db.polls.push({ id: nextId('polls'), groupId: group.id, question, options, multi: !!body.multi, closed: false, by: me, createdAt: now(), votes: [] });
      logActivity(group.id, me, { type: 'poll_add', question });
      bump(group);
      pushNotify(group, memberIds(group.id, true), me, uid, 'polls', { body: `${memberName(me)} asked: “${question}” Tap to vote.`, url: `/spliteasy/g/${group.id}?tab=trip&view=polls` });
      return { ok: true };
    }

    case 'vote_poll': {
      const [group, me] = membership(Number(body.groupId), uid);
      if (me === ADMIN_MEMBER) fail("The system admin isn't a member, so can't vote", 403);
      const poll = findRow('polls', group, body.id, 'This poll was deleted');
      if (poll.closed) fail('This poll is closed');
      const choices = [...new Set((Array.isArray(body.choices) ? body.choices : []).filter((c) => Number.isInteger(c) && c >= 0 && c < poll.options.length))];
      if (!poll.multi && choices.length > 1) fail('Pick just one option');
      poll.votes = poll.votes.filter((v) => v.m !== me).concat(choices.map((c) => ({ m: me, c })));
      bump(group);
      return { ok: true };
    }

    case 'close_poll': {
      const [group, me] = membership(Number(body.groupId), uid);
      const poll = findRow('polls', group, body.id, 'This poll was deleted');
      checkManager(poll, group, me, uid, 'poll');
      poll.closed = !!body.closed;
      logActivity(group.id, me, { type: body.closed ? 'poll_close' : 'poll_reopen', question: poll.question });
      bump(group);
      return { ok: true };
    }

    case 'delete_poll': {
      const [group, me] = membership(Number(body.groupId), uid);
      const poll = findRow('polls', group, body.id, 'This poll was already deleted');
      checkManager(poll, group, me, uid, 'poll');
      db.polls = db.polls.filter((x) => x !== poll);
      logActivity(group.id, me, { type: 'poll_delete', question: poll.question });
      bump(group);
      return { ok: true };
    }

    case 'push_config': {
      const here = !!body.endpoint && db.pushSubs.some((x) => x.endpoint === body.endpoint && x.userId === uid);
      return { key: b64u(vapid.public), kinds: pushKinds(uid), thisDevice: here, off: !switchOn('push') };
    }

    case 'push_subscribe': {
      const endpoint = String(body.endpoint ?? '');
      const p256dh = Buffer.from(String(body.keys?.p256dh ?? ''), 'base64url');
      const auth = Buffer.from(String(body.keys?.auth ?? ''), 'base64url');
      if (endpoint.length > 1000 || !pushEndpointOk(endpoint)) fail("This browser's notification service isn't supported");
      let pointOk = p256dh.length === 65 && p256dh[0] === 4 && auth.length === 16;
      if (pointOk) {
        try {
          const e = createECDH('prime256v1');
          e.generateKeys();
          e.computeSecret(p256dh);
        } catch {
          pointOk = false;
        }
      }
      if (!pointOk) fail('Please check the notification keys');
      let tz = String(body.tz ?? '');
      try {
        if (!tz || !Intl.supportedValuesOf('timeZone').includes(tz)) tz = '';
      } catch {
        tz = '';
      }
      const existing = db.pushSubs.find((x) => x.endpoint === endpoint);
      const fields = { userId: uid, p256dh: b64u(p256dh), auth: b64u(auth), tz: tz || existing?.tz || '' };
      if (existing) Object.assign(existing, fields);
      else db.pushSubs.push({ id: nextId('pushSubs'), endpoint, createdAt: now(), ...fields });
      const mine = db.pushSubs.filter((x) => x.userId === uid).sort((a, b) => b.id - a.id);
      const drop = new Set(mine.slice(PUSH_SUBS_PER_USER));
      db.pushSubs = db.pushSubs.filter((x) => !drop.has(x));
      return { ok: true };
    }

    case 'push_unsubscribe':
      db.pushSubs = db.pushSubs.filter((x) => !(x.endpoint === String(body.endpoint ?? '') && x.userId === uid));
      return { ok: true };

    case 'push_prefs': {
      const want = Array.isArray(body.kinds) ? body.kinds : [];
      const kinds = PUSH_KINDS.filter((k) => want.includes(k));
      db.pushPrefs.set(uid, { morningSent: null, ...db.pushPrefs.get(uid), kinds });
      return { kinds };
    }

    case 'push_test': {
      const subs = db.pushSubs.filter((x) => x.userId === uid);
      if (!subs.length) fail('Turn on notifications on this device first');
      for (const s of subs) db.pushLog.push({ userId: uid, endpoint: s.endpoint, kind: 'test', payload: { title: '🔔 SplitEasy', body: "Notifications are working. You'll hear about expenses and payments with you, tags and reminders.", url: '/spliteasy/account', tag: 'test' }, at: now() });
      return { sent: subs.length };
    }

    case 'push_selftest': {
      const p256dh = Buffer.from(String(body.p256dh ?? ''), 'base64url');
      const auth = Buffer.from(String(body.auth ?? ''), 'base64url');
      if (p256dh.length !== 65 || auth.length !== 16) fail('Bad keys');
      return { body: b64u(pushEncrypt('SplitEasy push self-test ✓', p256dh, auth)), authorization: vapidHeader('https://selftest.invalid/x', 60) };
    }

    case 'mute_group': {
      const [, me] = membership(Number(body.groupId), uid);
      if (me === ADMIN_MEMBER) fail("You're not a member of this group");
      db.members.find((m) => m.id === me).muted = !!body.muted;
      return { ok: true };
    }

    case 'remind': {
      const [group, me] = membership(Number(body.groupId), uid);
      const to = body.to;
      if (!Number.isInteger(to) || to === me || !memberIds(group.id, true).includes(to)) fail('Please choose who to remind');
      const currency = cleanCurrency(body.currency);
      if (!currency) fail('Unknown currency');
      const amount = validAmount(body.amount);
      const key = `${group.id}:${me}:${to}`;
      if ((db.pushReminds.get(key) ?? 0) > now() - 6 * 3600) fail(`You sent ${memberName(to)} a reminder in the last few hours. Give them a little time.`, 429);
      const sent = pushNotify(group, [to], me, uid, 'remind', {
        body: `${memberName(me)} sent a friendly reminder: you owe them ${money(amount, currency)}. Tap to settle up.`,
        url: `/spliteasy/g/${group.id}?tab=balances`,
        tag: `remind-${group.id}-${me}`,
      });
      if (sent) db.pushReminds.set(key, now());
      return { sent: sent > 0 };
    }

    // dev only: what would have been sent to the signed-in user, and running the 8 AM job now
    case 'dev_push_log':
      return { log: db.pushLog.filter((x) => x.userId === uid) };
    case 'dev_push_morning':
      pushMorning(true);
      return { ok: true };

    case 'save_doc': {
      const [group, me] = membership(Number(body.groupId), uid);
      const title = cleanText(body.title, 80);
      if (!title) fail('Please give it a name');
      const kind = DOC_KINDS.includes(body.kind) ? body.kind : 'other';
      const from = optionalDate(body.from);
      const to = from === null ? null : optionalDate(body.to) ?? from;
      if (from !== null && to < from) fail('The end date is before the start date');
      if (from !== null && (Date.parse(to) - Date.parse(from)) / 86400000 > 366) fail('Dates can cover a year at most');
      const time = from === null ? '' : validTime(body.time);
      let planId = body.planId ?? null;
      if (planId !== null) planId = db.plan.some((p) => p.id === planId && p.groupId === group.id) ? planId : null;
      const priv = !!body.private;
      const id = Number(body.id ?? 0);
      let shared;
      if (id) {
        const row = findDoc(group, me, id, 'This document was deleted by someone else');
        checkDocChange(row, group, me, uid);
        if (row.version !== Number(body.version ?? 0)) fail('Someone else just changed this. Close it to see their version.', 409);
        if (priv !== row.private && row.by !== me) fail('Only the person who added this can change who sees it', 403);
        shared = !priv || !row.private;
        Object.assign(row, { title, kind, from, to, time, planId, private: priv, version: row.version + 1, updatedAt: now() });
      } else {
        if (db.docs.filter((d) => d.groupId === group.id).length >= DOCS_MAX) fail(`This group has ${DOCS_MAX} documents already. Delete some old ones first.`);
        const [file, mime, size] = storeDocFile(body.file);
        db.docs.push({ id: nextId('docs'), groupId: group.id, title, kind, from, to, time, planId, private: priv, file, mime, size, done: false, doneBy: null, version: 1, by: me, createdAt: now(), updatedAt: now() });
        shared = !priv;
      }
      if (shared) logActivity(group.id, me, { type: id ? 'doc_edit' : 'doc_add', title });
      bump(group);
      return { ok: true };
    }

    case 'delete_doc': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findDoc(group, me, body.id, 'This document was already deleted');
      checkDocChange(row, group, me, uid);
      db.docs = db.docs.filter((x) => x !== row);
      db.files.delete(row.file);
      if (!row.private) logActivity(group.id, me, { type: 'doc_delete', title: row.title });
      bump(group);
      return { ok: true };
    }

    case 'toggle_doc': {
      requireSwitch('doc_done');
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findDoc(group, me, body.id, 'This document was deleted by someone else');
      Object.assign(row, { done: !!body.done, doneBy: body.done ? me : null, updatedAt: now() });
      if (row.private) bumpQuiet(group);
      else bump(group);
      return { ok: true };
    }

    case 'doc_file': {
      const [group, me] = membership(Number(body.groupId), uid);
      const row = findDoc(group, me, body.id, 'This document was deleted');
      const data = db.files.get(row.file);
      if (!data) fail('This file is missing on the server', 404);
      return { id: row.id, mime: row.mime, data: data.toString('base64') };
    }

    case 'mentions': {
      const mine = new Set(db.members.filter((m) => m.userId === uid && !m.removed).map((m) => m.id));
      const found = db.notes.flatMap((n) => n.tags.filter((t) => mine.has(t.m) && !t.seen).map((t) => ({ n, t })));
      found.sort((a, b) => b.t.at - a.t.at || b.n.id - a.n.id);
      return {
        mentions: found.slice(0, 20).map(({ n, t }) => {
          const g = db.groups.find((x) => x.id === n.groupId);
          const by = db.members.find((m) => m.id === t.by);
          return {
            noteId: n.id,
            groupId: g.id,
            groupName: g.name,
            emoji: g.emoji,
            by: by ? memberView(by, 0).name : 'System admin',
            text: [...n.body].slice(0, 100).join(''),
          };
        }),
      };
    }

    case 'seen_mentions': {
      const mine = db.members.filter((m) => m.userId === uid && m.groupId === Number(body.groupId)).map((m) => m.id);
      for (const n of db.notes) {
        if (body.noteId && n.id !== Number(body.noteId)) continue;
        for (const t of n.tags) if (mine.includes(t.m)) t.seen = true;
      }
      return { ok: true };
    }

    case 'invite_info': {
      const group = db.groups.find((g) => g.inviteToken === String(body.token ?? ''));
      if (!group) fail('This invite link is no longer valid. Ask for a new one.', 404);
      return {
        group: { id: group.id, name: group.name, emoji: group.emoji, members: memberIds(group.id, true).length },
        alreadyMember: db.members.some((m) => m.groupId === group.id && m.userId === uid && !m.removed),
        guests: db.members
          .filter((m) => m.groupId === group.id && m.userId === null && !m.removed)
          .map((m) => ({ id: m.id, name: m.name }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      };
    }

    case 'join': {
      const group = db.groups.find((g) => g.inviteToken === String(body.token ?? ''));
      if (!group) fail('This invite link is no longer valid. Ask for a new one.', 404);
      const mine = db.members.find((m) => m.groupId === group.id && m.userId === uid);
      if (mine && !mine.removed) return { groupId: group.id };
      const claim = Number(body.claimMemberId ?? 0);
      let me;
      if (claim) {
        if (mine) fail("You were in this group before, so you can't take over a guest. Join as yourself.");
        const g = db.members.find((m) => m.id === claim && m.groupId === group.id && m.userId === null && !m.removed);
        if (!g) fail('Someone else already claimed that name. Pick again.', 409);
        g.userId = uid;
        g.upi = null;
        me = g.id;
      } else if (mine) {
        mine.removed = false;
        me = mine.id;
      } else {
        me = nextId('members');
        db.members.push({ id: me, groupId: group.id, userId: uid, name: user.name, upi: null, removed: false });
      }
      logActivity(group.id, me, { type: 'member_join', name: user.name });
      bump(group);
      return { groupId: group.id };
    }

    // ---------- system admin dashboard ----------

    case 'admin_overview': {
      if (!isAdmin(user)) fail('Unknown action');
      const seen = (secs) => db.users.filter((u) => u.lastSeen >= now() - secs).length;
      return {
        accounts: db.users.length,
        newThisWeek: db.users.filter((u) => u.createdAt >= now() - 7 * 86400).length,
        signedIn: new Set([...db.sessions.values()].filter((s) => s.expires > now()).map((s) => s.userId)).size,
        activeNow: seen(300),
        activeDay: seen(86400),
        activeWeek: seen(7 * 86400),
        groups: db.groups.length,
        expenses: db.expenses.filter((e) => !e.deleted).length,
      };
    }

    case 'admin_groups': {
      if (!isAdmin(user)) fail('Unknown action');
      const q = cleanText(body.q, 60).toLowerCase();
      const groups = db.groups
        .map((g) => {
          const owner = db.users.find((u) => u.id === g.ownerId);
          const expenses = db.expenses.filter((e) => e.groupId === g.id && !e.deleted);
          const totals = {};
          for (const e of expenses) totals[e.currency] = (totals[e.currency] ?? 0) + e.amount;
          return {
            match: [g.name, owner?.name, owner?.email].some((v) => (v ?? '').toLowerCase().includes(q)),
            row: {
              id: g.id,
              name: g.name,
              emoji: g.emoji,
              owner: owner?.name ?? '',
              members: memberIds(g.id, true).length,
              expenses: expenses.length,
              updatedAt: g.updatedAt,
              totals: Object.keys(totals).sort().map((currency) => ({ currency, amount: totals[currency] })),
            },
          };
        })
        .filter((x) => x.match)
        .map((x) => x.row)
        .sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id)
        .slice(0, ADMIN_LIST_LIMIT);
      return { groups, limit: ADMIN_LIST_LIMIT };
    }

    case 'admin_switches':
      if (!isAdmin(user)) fail('Unknown action');
      return { off: switchedOff() };

    case 'admin_set_switch': {
      if (!isAdmin(user)) fail('Unknown action');
      const name = String(body.name ?? '');
      if (!SWITCHES.includes(name)) fail('Unknown feature');
      if (body.on) db.switchesOff.delete(name);
      else db.switchesOff.add(name);
      return { off: switchedOff() };
    }

    case 'admin_users': {
      if (!isAdmin(user)) fail('Unknown action');
      const q = cleanText(body.q, 60).toLowerCase();
      const users = db.users
        .filter((u) => u.name.toLowerCase().includes(q) || u.email.includes(q))
        .map((u) => ({
          id: u.id,
          name: u.name,
          email: u.email,
          createdAt: u.createdAt,
          lastSeen: u.lastSeen,
          google: u.googleSub !== null,
          devices: [...db.sessions.values()].filter((s) => s.userId === u.id && s.expires > now()).length,
          groups: db.members.filter((m) => m.userId === u.id && !m.removed).length,
        }))
        .sort((a, b) => b.lastSeen - a.lastSeen || b.id - a.id)
        .slice(0, ADMIN_LIST_LIMIT);
      return { users, limit: ADMIN_LIST_LIMIT };
    }

    case 'admin_ideas': {
      if (!isAdmin(user)) fail('Unknown action');
      return { ideas: [...db.ideas].sort((a, b) => b.id - a.id).slice(0, 500) };
    }

    case 'admin_save_idea': {
      if (!isAdmin(user)) fail('Unknown action');
      const text = String(body.body ?? '').replace(/\r\n?/g, '\n').trim();
      if (!text) fail('Please write your idea');
      if ([...text].length > NOTE_MAX) fail(`Ideas can be at most ${NOTE_MAX} characters`);
      const fields = {
        body: text,
        app: IDEA_APPS.includes(body.app) ? body.app : 'spliteasy',
        priority: Math.max(0, Math.min(2, Math.trunc(Number(body.priority ?? 1)) || 0)),
        status: IDEA_STATUSES.includes(body.status) ? body.status : 'new',
        updatedAt: now(),
      };
      const idea = body.id && db.ideas.find((i) => i.id === Number(body.id));
      if (idea) Object.assign(idea, fields);
      else if (!body.id) db.ideas.push({ id: nextId('ideas'), createdAt: now(), ...fields });
      return { ok: true };
    }

    case 'admin_delete_idea': {
      if (!isAdmin(user)) fail('Unknown action');
      db.ideas = db.ideas.filter((i) => i.id !== Number(body.id));
      return { ok: true };
    }

    default:
      fail('Unknown action');
  }
}

// ---------- seed ----------

/** A one-page PDF with a few lines of text, for the sample documents. */
function samplePdf(lines) {
  const text = lines.map((l, i) => `BT /F1 ${i ? 16 : 26} Tf 60 ${740 - i * 40} Td (${l}) Tj ET`).join('\n');
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

/** A small PNG that looks a bit like a booking with a QR code, for the sample documents. */
function samplePng(w = 600, h = 800) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      let c = [255, 255, 255];
      if (y < 140) c = [15, 140, 100];
      else if (x > 150 && x < 450 && y > 300 && y < 600) {
        const cell = ((Math.floor((x - 150) / 20) * 7 + Math.floor((y - 300) / 20) * 13) % 5) < 2;
        c = cell ? [20, 20, 20] : [255, 255, 255];
      } else if (y > 180 && y < 260 && x > 60 && x < 540 && (y - 180) % 40 < 16) c = [200, 205, 210];
      raw.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function seed() {
  const ctx = { cookie: null, setCookie: (v) => (ctx.cookie = v) };
  auth({ action: 'signup', name: 'Ranjith', email: 'demo@spliteasy.test', password: 'demo1234' }, ctx);
  auth({ action: 'profile', upi: 'ranjith@okaxis' }, ctx);
  const { groupId } = spliteasy(
    { action: 'create_group', name: 'Goa trip', emoji: '🏖️', currency: 'INR', guests: ['Arun', 'Priya', 'Karthik'] },
    ctx,
  );
  const [me, arun, priya, karthik] = memberIds(groupId, true);
  const everyone = [me, arun, priya, karthik].map((m) => ({ m, w: 1 }));
  const add = (desc, amount, payers, split, extra = {}) =>
    spliteasy({ action: 'save_expense', groupId, desc, currency: 'INR', amount, date: '2026-10-02', category: 'food', splitType: 'equal', payers, split, ...extra }, ctx);
  add('Flights to Goa', 2400000, [{ m: me, a: 2400000 }], everyone, { category: 'travel', date: '2026-10-01' });
  add('Villa (2 nights)', 1800000, [{ m: arun, a: 1000000 }, { m: priya, a: 800000 }], everyone, { category: 'stay' });
  add('Seafood dinner', 640000, [{ m: karthik, a: 640000 }], [{ m: me, w: 2 }, { m: arun, w: 1 }, { m: priya, w: 1 }, { m: karthik, w: 2 }], { splitType: 'shares', date: '2026-10-02' });
  add('Scuba diving', 1200000, [{ m: me, a: 1200000 }], [{ m: me, w: 600000 }, { m: priya, w: 600000 }], { splitType: 'exact', category: 'fun', date: '2026-10-03' });
  spliteasy({ action: 'save_payment', groupId, from: arun, to: me, currency: 'INR', amount: 200000, date: '2026-10-04', note: 'Cash' }, ctx);
  spliteasy({ action: 'save_note', groupId, body: 'Villa: 4 Palm Lane, Anjuna. Check-in after 2 pm.\nMap: https://maps.google.com/?q=Anjuna+Beach', pinned: true }, ctx);
  spliteasy({ action: 'save_note', groupId, body: 'Scooter rental options: www.example.com/scooters. Carry your licence!' }, ctx);
  add('Cab to Baga beach', 120000, [{ m: arun, a: 120000 }], everyone, { category: 'travel', date: '2026-10-03' });
  add('Breakfast at the shack', 96000, [{ m: priya, a: 96000 }], everyone, { date: '2026-10-03' });
  add('Sunset cruise', 320000, [{ m: me, a: 320000 }], everyone, { category: '', date: '2026-10-04' });
  add('Souvenirs', 250000, [{ m: priya, a: 250000 }], [{ m: priya, w: 1 }], { category: 'shopping', date: '2026-10-04' });
  spliteasy({ action: 'save_contact', groupId, name: 'Ravi (cab)', kind: 'driver', phone: '+91 98450 12345', info: 'Airport pickup at 6 am' }, ctx);
  spliteasy({ action: 'save_contact', groupId, name: 'Palm Lane Villa', kind: 'hotel', phone: '0832 226 1234', phone2: '+91 99000 11223', info: 'Ask for Mr. Dsouza at the front desk' }, ctx);
  // Trip tools on the Goa trip (Meera's flat keeps them off).
  spliteasy({ action: 'trip_settings', groupId, features: ['budget', 'kitty', 'checklist', 'plan', 'polls', 'quick', 'docs', 'food'], tripStart: '2026-10-01', tripEnd: '2026-10-06', budget: { total: 10000000, cats: { food: 1500000, fun: 2000000 } }, kittyHolder: me }, ctx);
  for (const m of [me, arun, priya, karthik]) {
    spliteasy({ action: 'save_payment', groupId, kind: 'kitty_in', from: m, to: me, currency: 'INR', amount: 300000, date: '2026-10-02', note: '' }, ctx);
  }
  add('Shack lunch', 180000, [{ m: me, a: 180000 }], everyone, { kitty: true, date: '2026-10-03' });
  add('Water and snacks', 45000, [{ m: me, a: 45000 }], everyone, { kitty: true, date: '2026-10-04', category: 'food' });
  const item = (text, kind, assignee = null, done = false) => {
    spliteasy({ action: 'save_item', groupId, text, kind, assignee }, ctx);
    if (done) spliteasy({ action: 'toggle_item', groupId, id: db.ids.checklist, done: true }, ctx);
  };
  item('Sunscreen', 'pack', null, true);
  item('Power bank', 'pack', arun);
  item('Swimwear', 'pack');
  item('Book the scuba slot', 'todo', priya, true);
  item('Rent two scooters', 'todo', me);
  const food = (dish, place, link = '', done = false) => {
    spliteasy({ action: 'save_food', groupId, dish, place, link }, ctx);
    if (done) spliteasy({ action: 'toggle_food', groupId, id: db.ids.food, done: true }, ctx);
  };
  food('Prawn balchão', "Britto's, Baga", 'https://maps.app.goo.gl/example1');
  food('Bebinca', 'Infantaria, Calangute', '', true);
  food('Fish thali', 'Ritz Classic, Panjim');
  const plan = (day, time, title, place = '', extra = {}) => spliteasy({ action: 'save_plan', groupId, day, time, title, place, ...extra }, ctx);
  plan('2026-10-01', '06:00', 'Airport pickup', 'Goa International Airport', { contactId: 1 });
  plan('2026-10-01', '14:00', 'Check in at the villa', 'Palm Lane, Anjuna', { contactId: 2, details: 'Keys with Mr. Dsouza' });
  plan('2026-10-02', '09:30', 'Scuba diving', 'Grande Island');
  plan('2026-10-03', '', 'Beach day', 'Baga Beach');
  const doc = (title, kind, file, extra = {}) => spliteasy({ action: 'save_doc', groupId, title, kind, file: { data: file.toString('base64') }, ...extra }, ctx);
  doc('IndiGo 6E-512 BLR → GOI', 'flight', samplePdf(['IndiGo  6E-512', 'BLR  ->  GOI', 'Thu 1 Oct 2026  04:10', 'PNR  K7X2QP', 'Seat 14C']), { from: '2026-10-01', time: '04:10', planId: 1 });
  doc('Palm Lane Villa booking', 'stay', samplePng(), { from: '2026-10-01', to: '2026-10-06' });
  doc('Travel insurance', 'other', samplePdf(['Travel insurance', 'Policy TI-2026-55812', 'Valid 1-6 Oct 2026']));
  spliteasy({ action: 'create_poll', groupId, question: 'Dinner tonight?', options: ['Seafood shack', 'Italian at the villa', 'Street food'] }, ctx);
  spliteasy({ action: 'vote_poll', groupId, id: db.ids.polls, choices: [0] }, ctx);
  db.polls.at(-1).votes.push({ m: arun, c: 0 }, { m: priya, c: 2 });

  db.ideas.push(
    { id: nextId('ideas'), body: 'Receipt photos on expenses', app: 'spliteasy', priority: 2, status: 'planned', createdAt: now() - 86400, updatedAt: now() },
    { id: nextId('ideas'), body: 'Recurring expenses for the flat rent', app: 'spliteasy', priority: 1, status: 'new', createdAt: now(), updatedAt: now() },
  );
  db.users[0].emailVerified = true; // admin rights need a proven address

  const other = { cookie: null, setCookie: (v) => (other.cookie = v) };
  auth({ action: 'signup', name: 'Meera', email: 'meera@spliteasy.test', password: 'meera1234' }, other);
  // Like an account made before the WhatsApp number existed: she gets the one-time pop-up.
  db.users.find((u) => u.email === 'meera@spliteasy.test').whatsappAsked = false;
  const flat = spliteasy({ action: 'create_group', name: 'Flat 12B', emoji: '🏠', currency: 'INR', guests: ['Divya'] }, other).groupId;
  const [meera, divya] = memberIds(flat, true);
  spliteasy({ action: 'save_expense', groupId: flat, desc: 'Electricity', currency: 'INR', amount: 184000, date: '2026-10-05', category: 'bills', splitType: 'equal', payers: [{ m: meera, a: 184000 }], split: [{ m: meera, w: 1 }, { m: divya, w: 1 }] }, other);
}
seed();

// ---------- Vite plugin ----------

function parseCookie(header) {
  const m = /(?:^|;\s*)apps_session=([^;]*)/.exec(header ?? '');
  return m ? decodeURIComponent(m[1]) : null;
}

function endpoint(handler) {
  return (req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const ctx = {
        cookie: parseCookie(req.headers.cookie),
        setCookie(value, maxAge) {
          res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax`);
        },
      };
      let status = 200;
      let data;
      try {
        if (req.method !== 'POST') fail('Method not allowed', 405);
        if (req.headers['x-requested-with'] !== 'fetch') fail('Bad request', 400);
        data = await handler(JSON.parse(raw || '{}'), ctx);
      } catch (e) {
        status = e instanceof Fail ? e.status : 400;
        data = { error: e instanceof Fail ? e.message : 'Bad request' };
        if (!(e instanceof Fail)) console.error(e);
      }
      // A little latency so loading states are visible in dev.
      setTimeout(() => {
        res.statusCode = status;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify(data));
      }, 120);
    });
  };
}

export default function mockApi() {
  return {
    name: 'apps-mock-api',
    configureServer(server) {
      server.middlewares.use('/api/auth.php', endpoint(auth));
      server.middlewares.use('/spliteasy/api/index.php', endpoint(spliteasy));
    },
    // Also under `vite preview`, to test the production build (service worker etc.) locally.
    configurePreviewServer(server) {
      server.middlewares.use('/api/auth.php', endpoint(auth));
      server.middlewares.use('/spliteasy/api/index.php', endpoint(spliteasy));
    },
  };
}
