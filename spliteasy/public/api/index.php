<?php
/**
 * SplitEasy API: groups, members (real users or name-only guests), expenses with
 * multiple payers, payments and an activity log. Balances and settle-up plans are
 * computed in the browser (src/lib/money.js) from the group state returned here.
 *
 * dev/mockApi.js mirrors this file for local development — keep the two in sync,
 * including `allocate`, which must match src/lib/money.js exactly.
 *
 * POST JSON { action, ... } with header X-Requested-With: fetch. Requires sign-in
 * (shared session from /api/auth.php).
 */
declare(strict_types=1);

require __DIR__ . '/../../api/lib/bootstrap.php';
require_once __DIR__ . '/files.php';
require_once __DIR__ . '/push.php';

const MAX_AMOUNT = 100000000000;
const SPLIT_TYPES = ['equal', 'exact', 'shares', 'percent'];
const CATEGORIES = ['food', 'travel', 'stay', 'shopping', 'fun', 'bills', 'other'];
const ACTIVITY_LIMIT = 100;
const NOTE_MAX = 2000;
const NOTES_PER_GROUP = 200;
const CONTACTS_PER_GROUP = 100;
const CONTACT_KINDS = ['driver', 'hotel', 'guide', 'food', 'emergency', 'other'];
const IDEA_APPS = ['spliteasy', 'site', 'new', 'other'];
const IDEA_STATUSES = ['new', 'planned', 'done'];
const FEATURES = ['budget', 'kitty', 'checklist', 'plan', 'polls', 'quick', 'docs', 'food']; // optional trip tools, per group
// Features the system admin can switch off for everyone (Dashboard → Features). The trip tools above, plus these.
// Switching one off hides it and refuses its actions; nothing is deleted, and each group's own choice comes back.
const SWITCHES = ['budget', 'kitty', 'plan', 'docs', 'checklist', 'polls', 'quick', 'split_last', 'offline', 'close', 'summary', 'remind', 'shortcut', 'push', 'later', 'private', 'mybudget', 'duplicate', 'expense_notes', 'categories', 'food', 'doc_done', 'swipe', 'insights_filters'];
const ACTION_SWITCH = [
    'save_my_note' => 'expense_notes', 'save_category' => 'categories', 'delete_category' => 'categories',
    'save_later' => 'later', 'save_private' => 'private', 'my_budget' => 'mybudget',
    'save_item' => 'checklist', 'toggle_item' => 'checklist', 'delete_item' => 'checklist',
    'save_plan' => 'plan', 'delete_plan' => 'plan',
    'create_poll' => 'polls', 'vote_poll' => 'polls', 'close_poll' => 'polls', 'delete_poll' => 'polls',
    'save_doc' => 'docs', 'delete_doc' => 'docs', 'doc_file' => 'docs',
    'toggle_doc' => 'docs',
    'save_food' => 'food', 'toggle_food' => 'food', 'delete_food' => 'food',
    'remind' => 'remind',
    'push_subscribe' => 'push', 'push_test' => 'push',
];
const CHECKLIST_MAX = 300;
const PLAN_MAX = 300;
const POLLS_MAX = 100;
const DOCS_MAX = 50;
const FOOD_MAX = 200;
const PRIVATE_MAX = 1000; // "only me" expenses per person per group
const CATEGORIES_MAX = 30; // a group's own categories, on top of CATEGORIES
const EXPENSE_NOTE_MAX = 500;
const DOC_BYTES = 10485760; // 10 MB per file
const DOC_KINDS = ['flight', 'stay', 'cab', 'train', 'entry', 'other'];
const IMAGE_MAX_SIDE = 2400;
const ADMIN_MEMBER = 0; // member id used for changes by the system admin, who is never a member
const ADMIN_LIST_LIMIT = 200;

const SPLITEASY_SCHEMA = [
    'CREATE TABLE IF NOT EXISTS se_groups (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(60) NOT NULL,
        emoji VARCHAR(16) NOT NULL,
        currency CHAR(3) NOT NULL,
        rates TEXT NOT NULL,
        invite_token CHAR(32) NOT NULL UNIQUE,
        owner_id INT UNSIGNED NOT NULL,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        seq INT UNSIGNED NOT NULL DEFAULT 0,
        created_at INT NOT NULL,
        updated_at INT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_members (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        user_id INT UNSIGNED NULL,
        name VARCHAR(60) NOT NULL,
        upi VARCHAR(100) NULL,
        removed TINYINT(1) NOT NULL DEFAULT 0,
        created_at INT NOT NULL,
        UNIQUE KEY (group_id, user_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_expenses (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        description VARCHAR(80) NOT NULL,
        currency CHAR(3) NOT NULL,
        amount BIGINT NOT NULL,
        spent_on DATE NOT NULL,
        category VARCHAR(20) NOT NULL DEFAULT \'\',
        split_type VARCHAR(8) NOT NULL,
        seq INT UNSIGNED NOT NULL,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        updated_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        deleted TINYINT(1) NOT NULL DEFAULT 0,
        INDEX (group_id, deleted),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_expense_payers (
        expense_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        amount BIGINT NOT NULL,
        PRIMARY KEY (expense_id, member_id),
        FOREIGN KEY (expense_id) REFERENCES se_expenses(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_expense_shares (
        expense_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        amount BIGINT NOT NULL,
        weight BIGINT NOT NULL,
        PRIMARY KEY (expense_id, member_id),
        FOREIGN KEY (expense_id) REFERENCES se_expenses(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_payments (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        from_member INT UNSIGNED NOT NULL,
        to_member INT UNSIGNED NOT NULL,
        currency CHAR(3) NOT NULL,
        amount BIGINT NOT NULL,
        paid_on DATE NOT NULL,
        note VARCHAR(80) NOT NULL DEFAULT \'\',
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        deleted TINYINT(1) NOT NULL DEFAULT 0,
        INDEX (group_id, deleted),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_activity (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        data TEXT NOT NULL,
        at INT NOT NULL,
        INDEX (group_id, id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_notes (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        body TEXT NOT NULL,
        pinned TINYINT(1) NOT NULL DEFAULT 0,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_note_mentions (
        note_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        tagged_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        seen_at INT NOT NULL DEFAULT 0,
        PRIMARY KEY (note_id, member_id),
        INDEX (member_id, seen_at),
        FOREIGN KEY (note_id) REFERENCES se_notes(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_contacts (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        name VARCHAR(60) NOT NULL,
        kind VARCHAR(12) NOT NULL,
        phone VARCHAR(24) NOT NULL,
        phone2 VARCHAR(24) NOT NULL DEFAULT \'\',
        info VARCHAR(200) NOT NULL DEFAULT \'\',
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS admin_ideas (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        body TEXT NOT NULL,
        app VARCHAR(12) NOT NULL,
        priority TINYINT NOT NULL DEFAULT 1,
        status VARCHAR(8) NOT NULL DEFAULT \'new\',
        created_at INT NOT NULL,
        updated_at INT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    // trip tools, kitty, closing a trip, safe retries of changes made offline (2026-12)
    'ALTER TABLE se_groups ADD COLUMN features VARCHAR(100) NOT NULL DEFAULT \'\'',
    'ALTER TABLE se_groups ADD COLUMN trip_start DATE NULL',
    'ALTER TABLE se_groups ADD COLUMN trip_end DATE NULL',
    'ALTER TABLE se_groups ADD COLUMN budget VARCHAR(1000) NOT NULL DEFAULT \'\'',
    'ALTER TABLE se_groups ADD COLUMN kitty_holder INT UNSIGNED NULL',
    'ALTER TABLE se_groups ADD COLUMN closed_at INT NOT NULL DEFAULT 0',
    'ALTER TABLE se_expenses ADD COLUMN kitty TINYINT(1) NOT NULL DEFAULT 0',
    'ALTER TABLE se_expenses ADD COLUMN client_id CHAR(36) NULL',
    'ALTER TABLE se_expenses ADD UNIQUE KEY uniq_client (group_id, client_id)',
    'ALTER TABLE se_payments ADD COLUMN kind VARCHAR(12) NOT NULL DEFAULT \'\'',
    'ALTER TABLE se_payments ADD COLUMN client_id CHAR(36) NULL',
    'ALTER TABLE se_payments ADD UNIQUE KEY uniq_client (group_id, client_id)',
    'CREATE TABLE IF NOT EXISTS se_checklist (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        text VARCHAR(120) NOT NULL,
        kind VARCHAR(8) NOT NULL,
        assignee INT UNSIGNED NULL,
        done TINYINT(1) NOT NULL DEFAULT 0,
        done_by INT UNSIGNED NULL,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_plan (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        day DATE NOT NULL,
        time CHAR(5) NOT NULL DEFAULT \'\',
        title VARCHAR(100) NOT NULL,
        place VARCHAR(200) NOT NULL DEFAULT \'\',
        contact_id INT UNSIGNED NULL,
        details VARCHAR(500) NOT NULL DEFAULT \'\',
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id, day),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_polls (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        question VARCHAR(120) NOT NULL,
        options TEXT NOT NULL,
        multi TINYINT(1) NOT NULL DEFAULT 0,
        closed TINYINT(1) NOT NULL DEFAULT 0,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_poll_votes (
        poll_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        choice TINYINT UNSIGNED NOT NULL,
        PRIMARY KEY (poll_id, member_id, choice),
        FOREIGN KEY (poll_id) REFERENCES se_polls(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    // tickets & documents (2026-12)
    'CREATE TABLE IF NOT EXISTS se_docs (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        title VARCHAR(80) NOT NULL,
        kind VARCHAR(8) NOT NULL,
        day_from DATE NULL,
        day_to DATE NULL,
        time CHAR(5) NOT NULL DEFAULT \'\',
        plan_id INT UNSIGNED NULL,
        private TINYINT(1) NOT NULL DEFAULT 0,
        file VARCHAR(40) NOT NULL,
        mime VARCHAR(30) NOT NULL,
        size INT UNSIGNED NOT NULL,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    // phone notifications (2026-12)
    'CREATE TABLE IF NOT EXISTS se_push_keys (
        id TINYINT UNSIGNED PRIMARY KEY,
        private_pem TEXT NOT NULL,
        public_key VARCHAR(100) NOT NULL
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_push_subs (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        user_id INT UNSIGNED NOT NULL,
        endpoint_hash CHAR(64) NOT NULL UNIQUE,
        endpoint VARCHAR(1000) NOT NULL,
        p256dh VARCHAR(100) NOT NULL,
        auth VARCHAR(40) NOT NULL,
        tz VARCHAR(40) NOT NULL DEFAULT \'\',
        created_at INT NOT NULL,
        last_ok INT NOT NULL DEFAULT 0,
        INDEX (user_id),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_push_prefs (
        user_id INT UNSIGNED PRIMARY KEY,
        kinds VARCHAR(100) NOT NULL,
        morning_sent DATE NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'CREATE TABLE IF NOT EXISTS se_push_queue (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sub_id INT UNSIGNED NOT NULL,
        payload TEXT NOT NULL,
        created_at INT NOT NULL,
        tries TINYINT UNSIGNED NOT NULL DEFAULT 0,
        next_at INT NOT NULL DEFAULT 0,
        claim CHAR(16) NULL,
        claimed_at INT NOT NULL DEFAULT 0,
        INDEX (claim),
        FOREIGN KEY (sub_id) REFERENCES se_push_subs(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'CREATE TABLE IF NOT EXISTS se_push_reminds (
        group_id INT UNSIGNED NOT NULL,
        from_member INT UNSIGNED NOT NULL,
        to_member INT UNSIGNED NOT NULL,
        at INT NOT NULL,
        PRIMARY KEY (group_id, from_member, to_member),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB',
    'ALTER TABLE se_members ADD COLUMN muted TINYINT(1) NOT NULL DEFAULT 0',
    // features the system admin has switched off for everyone (2026-12)
    'CREATE TABLE IF NOT EXISTS se_switches_off (
        name VARCHAR(20) PRIMARY KEY,
        at INT NOT NULL
    ) ENGINE=InnoDB',
    // pay later: something part paid. What's left = total - the live expenses pointing at it (2027-01)
    'CREATE TABLE IF NOT EXISTS se_later (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        title VARCHAR(80) NOT NULL,
        currency CHAR(3) NOT NULL,
        total BIGINT NOT NULL,
        due DATE NULL,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        INDEX (due),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'ALTER TABLE se_expenses ADD COLUMN later_id INT UNSIGNED NULL, ADD COLUMN in_budget TINYINT(1) NOT NULL DEFAULT 1, ADD INDEX idx_later (later_id)',
    // "only me" expenses live in their own table, so they can't leak into balances, totals or exports (2027-01)
    'CREATE TABLE IF NOT EXISTS se_private (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        description VARCHAR(80) NOT NULL,
        currency CHAR(3) NOT NULL,
        amount BIGINT NOT NULL,
        spent_on DATE NOT NULL,
        category VARCHAR(20) NOT NULL DEFAULT \'\',
        client_id CHAR(36) NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (member_id),
        UNIQUE KEY uniq_client (group_id, client_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE,
        FOREIGN KEY (member_id) REFERENCES se_members(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'ALTER TABLE se_members ADD COLUMN my_budget BIGINT NOT NULL DEFAULT 0',
    // a group's own categories; expenses refer to them as "c<id>" in their category column (2027-01)
    'CREATE TABLE IF NOT EXISTS se_categories (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        name VARCHAR(24) NOT NULL,
        emoji VARCHAR(16) NOT NULL,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'ALTER TABLE se_groups MODIFY budget VARCHAR(3000) NOT NULL DEFAULT \'\'',
    // notes on expenses: one the group sees, and one per person only they see (2027-01)
    'ALTER TABLE se_expenses ADD COLUMN note VARCHAR(500) NOT NULL DEFAULT \'\'',
    'ALTER TABLE se_private ADD COLUMN note VARCHAR(500) NOT NULL DEFAULT \'\'',
    'CREATE TABLE IF NOT EXISTS se_expense_notes (
        expense_id INT UNSIGNED NOT NULL,
        member_id INT UNSIGNED NOT NULL,
        note VARCHAR(500) NOT NULL,
        PRIMARY KEY (expense_id, member_id),
        INDEX (member_id),
        FOREIGN KEY (expense_id) REFERENCES se_expenses(id) ON DELETE CASCADE,
        FOREIGN KEY (member_id) REFERENCES se_members(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    // must-try food, and ticking off tickets & docs (2027-01)
    'CREATE TABLE IF NOT EXISTS se_food (
        id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        group_id INT UNSIGNED NOT NULL,
        dish VARCHAR(80) NOT NULL,
        place VARCHAR(100) NOT NULL DEFAULT \'\',
        link VARCHAR(1000) NOT NULL DEFAULT \'\',
        done TINYINT(1) NOT NULL DEFAULT 0,
        done_by INT UNSIGNED NULL,
        version INT UNSIGNED NOT NULL DEFAULT 1,
        created_by INT UNSIGNED NOT NULL,
        created_at INT NOT NULL,
        updated_at INT NOT NULL,
        INDEX (group_id),
        FOREIGN KEY (group_id) REFERENCES se_groups(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4',
    'ALTER TABLE se_docs ADD COLUMN done TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN done_by INT UNSIGNED NULL',
];

$in = input();
$db = db();
migrate($db, 'spliteasy', SPLITEASY_SCHEMA);
$user = require_user($db);
$uid = (int) $user['id'];
$action = (string) ($in['action'] ?? '');
register_shutdown_function(fn () => push_after_reply($db)); // notifications go out after the reply

// ---------- helpers ----------

/** Same algorithm as allocate() in src/lib/money.js. */
function allocate(int $total, string $type, array $split, int $seq): array
{
    if (!in_array($type, SPLIT_TYPES, true)) fail('Unknown split type');
    if (!$split) fail('Pick at least one person to split with');
    $rows = [];
    foreach ($split as $r) {
        $w = $type === 'equal' ? 1 : $r['w'];
        if (!is_int($w) || $w < 0) fail('Split values must be whole, positive numbers');
        if ($type === 'shares' && $w > 1000) fail('Shares can be at most 1000 each');
        $rows[] = ['m' => $r['m'], 'w' => $w];
    }
    $sum = array_sum(array_column($rows, 'w'));
    if ($type === 'exact') {
        if ($sum !== $total) fail('Exact amounts must add up to the total');
        return array_map(fn ($r) => $r + ['a' => $r['w']], $rows);
    }
    if ($type === 'percent' && $sum !== 10000) fail('Percentages must add up to 100%');
    if ($sum <= 0) fail('Split values must add up to more than zero');
    $n = count($rows);
    $parts = [];
    foreach ($rows as $i => $r) {
        $parts[] = $r + [
            'a' => intdiv($total * $r['w'], $sum),
            'frac' => ($total * $r['w']) % $sum,
            'rot' => ((($i - $seq) % $n) + $n) % $n,
        ];
    }
    $rem = $total - array_sum(array_column($parts, 'a'));
    $order = array_keys(array_filter($parts, fn ($p) => $p['w'] > 0));
    usort($order, fn ($x, $y) => ($parts[$y]['frac'] <=> $parts[$x]['frac']) ?: ($parts[$x]['rot'] <=> $parts[$y]['rot']));
    for ($k = 0; $rem > 0; $k = ($k + 1) % count($order), $rem--) {
        $parts[$order[$k]]['a']++;
    }
    return array_map(fn ($p) => ['m' => $p['m'], 'w' => $p['w'], 'a' => $p['a']], $parts);
}

function valid_date($d): string
{
    $d = (string) $d;
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $d, $m) || !checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
        fail('Please pick a valid date');
    }
    return $d;
}

function valid_amount($a): int
{
    if (!is_int($a) || $a <= 0 || $a > MAX_AMOUNT) fail('Please enter a valid amount');
    return $a;
}

function valid_emoji($e): string
{
    $e = trim((string) $e);
    return $e !== '' && mb_strlen($e) <= 4 && strlen($e) <= 16 ? $e : '👥';
}

/**
 * The group and the caller's member id in it (locks the group row when $lock), or 404.
 * The system admin can open any group without joining it, as ADMIN_MEMBER.
 */
function membership(PDO $db, int $groupId, int $uid, bool $lock = false): array
{
    $st = $db->prepare('SELECT * FROM se_groups WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''));
    $st->execute([$groupId]);
    $group = $st->fetch();
    $st = $db->prepare('SELECT id FROM se_members WHERE group_id = ? AND user_id = ? AND removed = 0');
    $st->execute([$groupId, $uid]);
    $memberId = $st->fetchColumn();
    if ($group && !$memberId && is_admin($GLOBALS['user'])) return [$group, ADMIN_MEMBER];
    if (!$group || !$memberId) fail('Group not found', 404);
    return [$group, (int) $memberId];
}

function require_admin(array $user): void
{
    if (!is_admin($user)) fail('Unknown action'); // same answer as an action that doesn't exist
}

/** LIKE pattern for a search box value. */
function like_pattern($q): string
{
    return '%' . addcslashes(clean_text($q, 60), '%_\\') . '%';
}

/** Member ids of a group (including removed ones, which old expenses may reference). */
function member_ids(PDO $db, int $groupId, bool $activeOnly): array
{
    $st = $db->prepare('SELECT id FROM se_members WHERE group_id = ?' . ($activeOnly ? ' AND removed = 0' : ''));
    $st->execute([$groupId]);
    return array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
}

function bump(PDO $db, int $groupId): void
{
    $db->prepare('UPDATE se_groups SET version = version + 1, updated_at = ? WHERE id = ?')->execute([time(), $groupId]);
}

/** A change only its owner can see: their other devices refetch, but the group doesn't look updated to anyone. */
function bump_quiet(PDO $db, int $groupId): void
{
    $db->prepare('UPDATE se_groups SET version = version + 1 WHERE id = ?')->execute([$groupId]);
}

/** The pay-later item's "full price": more than what has been paid of it. */
function later_total($value, int $paid): int
{
    if (!is_int($value) || $value > MAX_AMOUNT) fail('Please enter the full price');
    if ($value <= $paid) fail("The full price must be more than what's already paid");
    return $value;
}

function later_paid(PDO $db, int $laterId): int
{
    $st = $db->prepare('SELECT COALESCE(SUM(amount), 0) FROM se_expenses WHERE later_id = ? AND deleted = 0');
    $st->execute([$laterId]);
    return (int) $st->fetchColumn();
}

/** The group's own category ids, as expenses store them ("c12"). */
function own_categories(PDO $db, int $gid): array
{
    $st = $db->prepare('SELECT id FROM se_categories WHERE group_id = ? ORDER BY id');
    $st->execute([$gid]);
    return array_map(fn ($id) => "c$id", $st->fetchAll(PDO::FETCH_COLUMN));
}

/** A built-in category or one of the group's own; anything else (or one deleted meanwhile) is no category. */
function clean_category(PDO $db, int $gid, $value): string
{
    if (!is_string($value) || $value === '') return '';
    return in_array($value, CATEGORIES, true) || in_array($value, own_categories($db, $gid), true) ? $value : '';
}

/** One person's own note on a shared expense; empty removes it. */
function save_my_note(PDO $db, int $expenseId, int $me, string $note): void
{
    if ($note === '') {
        $db->prepare('DELETE FROM se_expense_notes WHERE expense_id = ? AND member_id = ?')->execute([$expenseId, $me]);
    } else {
        $db->prepare('INSERT INTO se_expense_notes (expense_id, member_id, note) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE note = VALUES(note)')->execute([$expenseId, $me, $note]);
    }
}

/** What only this member may see: their private expenses, private notes and their own budget. Nobody else, not even the admin. */
function my_things(PDO $db, int $gid, int $meId): array
{
    if ($meId === ADMIN_MEMBER) return ['budget' => 0, 'expenses' => [], 'notes' => (object) []];
    $st = $db->prepare('SELECT my_budget FROM se_members WHERE id = ?');
    $st->execute([$meId]);
    $budget = (int) $st->fetchColumn();
    $st = $db->prepare('SELECT n.expense_id, n.note FROM se_expense_notes n JOIN se_expenses e ON e.id = n.expense_id WHERE e.group_id = ? AND e.deleted = 0 AND n.member_id = ?');
    $st->execute([$gid, $meId]);
    $notes = [];
    foreach ($st->fetchAll() as $n) $notes[(int) $n['expense_id']] = $n['note'];
    $st = $db->prepare('SELECT * FROM se_private WHERE group_id = ? AND member_id = ? ORDER BY spent_on DESC, id DESC');
    $st->execute([$gid, $meId]);
    return ['budget' => $budget, 'notes' => (object) $notes, 'expenses' => array_map(fn ($p) => [
        'id' => (int) $p['id'],
        'desc' => $p['description'],
        'currency' => $p['currency'],
        'amount' => (int) $p['amount'],
        'date' => $p['spent_on'],
        'category' => $p['category'],
        'note' => $p['note'],
        'createdAt' => (int) $p['created_at'],
    ], $st->fetchAll())];
}

function log_activity(PDO $db, int $groupId, int $memberId, array $data): void
{
    $db->prepare('INSERT INTO se_activity (group_id, member_id, data, at) VALUES (?, ?, ?, ?)')
        ->execute([$groupId, $memberId, json_encode($data, JSON_UNESCAPED_UNICODE), time()]);
}

/** Net balance per currency for one member: positive = gets back. */
function member_net(PDO $db, int $groupId, int $memberId): array
{
    $st = $db->prepare('SELECT currency, SUM(v) AS net FROM (
        SELECT e.currency, p.amount AS v FROM se_expense_payers p JOIN se_expenses e ON e.id = p.expense_id
            WHERE e.group_id = ? AND e.deleted = 0 AND p.member_id = ?
        UNION ALL
        SELECT e.currency, -s.amount FROM se_expense_shares s JOIN se_expenses e ON e.id = s.expense_id
            WHERE e.group_id = ? AND e.deleted = 0 AND s.member_id = ?
        UNION ALL
        SELECT currency, amount FROM se_payments WHERE group_id = ? AND deleted = 0 AND from_member = ?
        UNION ALL
        SELECT currency, -amount FROM se_payments WHERE group_id = ? AND deleted = 0 AND to_member = ?
    ) t GROUP BY currency HAVING net <> 0');
    $st->execute([$groupId, $memberId, $groupId, $memberId, $groupId, $memberId, $groupId, $memberId]);
    $out = [];
    foreach ($st->fetchAll() as $r) {
        $out[$r['currency']] = (int) $r['net'];
    }
    return $out;
}

function group_state(PDO $db, array $group, int $meId, int $uid): array
{
    $gid = (int) $group['id'];

    // Who a 🔔 reminder can reach as a phone notification (else it goes by WhatsApp).
    $nudge = [];
    $st = !switch_on('push') || !switch_on('remind') ? null : $db->prepare('SELECT DISTINCT s.user_id, p.kinds FROM se_members m JOIN se_push_subs s ON s.user_id = m.user_id
        LEFT JOIN se_push_prefs p ON p.user_id = m.user_id WHERE m.group_id = ? AND m.removed = 0 AND m.muted = 0');
    if ($st) $st->execute([$gid]);
    foreach ($st ? $st->fetchAll() : [] as $n) {
        if (in_array('remind', $n['kinds'] === null ? PUSH_DEFAULT_KINDS : explode(',', $n['kinds']), true)) $nudge[(int) $n['user_id']] = true;
    }
    $muted = false;
    $st = $db->prepare('SELECT m.id, m.user_id, m.removed, m.muted, COALESCE(u.name, m.name) AS name, COALESCE(u.upi, m.upi) AS upi, u.whatsapp
        FROM se_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY m.id');
    $st->execute([$gid]);
    $members = [];
    foreach ($st->fetchAll() as $m) {
        if ((int) $m['id'] === $meId) $muted = (bool) $m['muted'];
        $members[] = [
            'id' => (int) $m['id'],
            'name' => $m['name'],
            'upi' => $m['upi'] ?? '',
            'whatsapp' => $m['whatsapp'] ?? '', // only people with an account who added one
            'linked' => $m['user_id'] !== null,
            'removed' => (bool) $m['removed'],
            'isMe' => (int) $m['id'] === $meId,
            'canNudge' => $m['user_id'] !== null && isset($nudge[(int) $m['user_id']]),
        ];
    }

    $st = $db->prepare('SELECT * FROM se_expenses WHERE group_id = ? AND deleted = 0 ORDER BY spent_on DESC, id DESC');
    $st->execute([$gid]);
    $expenses = [];
    foreach ($st->fetchAll() as $e) {
        $expenses[(int) $e['id']] = [
            'id' => (int) $e['id'],
            'desc' => $e['description'],
            'currency' => $e['currency'],
            'amount' => (int) $e['amount'],
            'date' => $e['spent_on'],
            'category' => $e['category'],
            'note' => $e['note'],
            'splitType' => $e['split_type'],
            'kitty' => (bool) $e['kitty'],
            'inBudget' => (bool) $e['in_budget'],
            'laterId' => $e['later_id'] === null ? null : (int) $e['later_id'],
            'seq' => (int) $e['seq'],
            'version' => (int) $e['version'],
            'createdBy' => (int) $e['created_by'],
            'updatedBy' => (int) $e['updated_by'],
            'createdAt' => (int) $e['created_at'],
            'updatedAt' => (int) $e['updated_at'],
            'payers' => [],
            'shares' => [],
        ];
    }
    if ($expenses) {
        $ids = implode(',', array_keys($expenses)); // integers from our own table
        foreach ($db->query("SELECT * FROM se_expense_payers WHERE expense_id IN ($ids) ORDER BY member_id") as $p) {
            $expenses[(int) $p['expense_id']]['payers'][] = ['m' => (int) $p['member_id'], 'a' => (int) $p['amount']];
        }
        foreach ($db->query("SELECT * FROM se_expense_shares WHERE expense_id IN ($ids) ORDER BY member_id") as $s) {
            $expenses[(int) $s['expense_id']]['shares'][] = ['m' => (int) $s['member_id'], 'a' => (int) $s['amount'], 'w' => (int) $s['weight']];
        }
    }

    $st = $db->prepare('SELECT * FROM se_categories WHERE group_id = ? ORDER BY id');
    $st->execute([$gid]);
    $categories = array_map(fn ($c) => ['id' => "c{$c['id']}", 'name' => $c['name'], 'emoji' => $c['emoji'], 'by' => (int) $c['created_by']], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_later WHERE group_id = ? ORDER BY due IS NULL, due, id');
    $st->execute([$gid]);
    $later = array_map(fn ($l) => [
        'id' => (int) $l['id'],
        'title' => $l['title'],
        'currency' => $l['currency'],
        'total' => (int) $l['total'],
        'due' => $l['due'],
        'version' => (int) $l['version'],
        'by' => (int) $l['created_by'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_payments WHERE group_id = ? AND deleted = 0 ORDER BY paid_on DESC, id DESC');
    $st->execute([$gid]);
    $payments = array_map(fn ($p) => [
        'id' => (int) $p['id'],
        'from' => (int) $p['from_member'],
        'to' => (int) $p['to_member'],
        'currency' => $p['currency'],
        'amount' => (int) $p['amount'],
        'date' => $p['paid_on'],
        'note' => $p['note'],
        'kind' => $p['kind'],
        'createdBy' => (int) $p['created_by'],
        'createdAt' => (int) $p['created_at'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_notes WHERE group_id = ? ORDER BY pinned DESC, id DESC');
    $st->execute([$gid]);
    $noteRows = $st->fetchAll();
    $st = $db->prepare('SELECT x.note_id, x.member_id FROM se_note_mentions x JOIN se_notes n ON n.id = x.note_id WHERE n.group_id = ? ORDER BY x.member_id');
    $st->execute([$gid]);
    $mentions = [];
    foreach ($st->fetchAll() as $x) {
        $mentions[(int) $x['note_id']][] = (int) $x['member_id'];
    }
    $notes = array_map(fn ($n) => [
        'id' => (int) $n['id'],
        'mentions' => $mentions[(int) $n['id']] ?? [],
        'body' => $n['body'],
        'pinned' => (bool) $n['pinned'],
        'version' => (int) $n['version'],
        'by' => (int) $n['created_by'],
        'createdAt' => (int) $n['created_at'],
        'updatedAt' => (int) $n['updated_at'],
    ], $noteRows);

    $st = $db->prepare('SELECT * FROM se_contacts WHERE group_id = ? ORDER BY name, id');
    $st->execute([$gid]);
    $contacts = array_map(fn ($c) => [
        'id' => (int) $c['id'],
        'name' => $c['name'],
        'kind' => $c['kind'],
        'phone' => $c['phone'],
        'phone2' => $c['phone2'],
        'info' => $c['info'],
        'version' => (int) $c['version'],
        'by' => (int) $c['created_by'],
        'createdAt' => (int) $c['created_at'],
        'updatedAt' => (int) $c['updated_at'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_checklist WHERE group_id = ? ORDER BY id');
    $st->execute([$gid]);
    $checklist = array_map(fn ($c) => [
        'id' => (int) $c['id'],
        'text' => $c['text'],
        'kind' => $c['kind'],
        'assignee' => $c['assignee'] === null ? null : (int) $c['assignee'],
        'done' => (bool) $c['done'],
        'doneBy' => $c['done_by'] === null ? null : (int) $c['done_by'],
        'by' => (int) $c['created_by'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_food WHERE group_id = ? ORDER BY id');
    $st->execute([$gid]);
    $food = array_map(fn ($f) => [
        'id' => (int) $f['id'],
        'dish' => $f['dish'],
        'place' => $f['place'],
        'link' => $f['link'],
        'done' => (bool) $f['done'],
        'doneBy' => $f['done_by'] === null ? null : (int) $f['done_by'],
        'version' => (int) $f['version'],
        'by' => (int) $f['created_by'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_plan WHERE group_id = ? ORDER BY day, time, id');
    $st->execute([$gid]);
    $plan = array_map(fn ($p) => [
        'id' => (int) $p['id'],
        'day' => $p['day'],
        'time' => $p['time'],
        'title' => $p['title'],
        'place' => $p['place'],
        'contactId' => $p['contact_id'] === null ? null : (int) $p['contact_id'],
        'details' => $p['details'],
        'version' => (int) $p['version'],
        'by' => (int) $p['created_by'],
    ], $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_polls WHERE group_id = ? ORDER BY id DESC');
    $st->execute([$gid]);
    $polls = [];
    foreach ($st->fetchAll() as $p) {
        $options = json_decode($p['options'], true) ?: [];
        $polls[(int) $p['id']] = [
            'id' => (int) $p['id'],
            'question' => $p['question'],
            'options' => $options,
            'multi' => (bool) $p['multi'],
            'closed' => (bool) $p['closed'],
            'by' => (int) $p['created_by'],
            'createdAt' => (int) $p['created_at'],
            'votes' => array_fill(0, count($options), []),
        ];
    }
    $st = $db->prepare('SELECT v.* FROM se_poll_votes v JOIN se_polls p ON p.id = v.poll_id WHERE p.group_id = ? ORDER BY v.member_id');
    $st->execute([$gid]);
    foreach ($st->fetchAll() as $v) {
        $pid = (int) $v['poll_id'];
        $c = (int) $v['choice'];
        if (isset($polls[$pid]['votes'][$c])) $polls[$pid]['votes'][$c][] = (int) $v['member_id'];
    }

    // Private documents are seen only by whoever added them (not even by the system admin).
    $st = $db->prepare('SELECT * FROM se_docs WHERE group_id = ? AND (private = 0 OR created_by = ?) ORDER BY id');
    $st->execute([$gid, $meId]);
    $docs = array_map('doc_view', $st->fetchAll());

    $st = $db->prepare('SELECT * FROM se_activity WHERE group_id = ? ORDER BY id DESC LIMIT ' . ACTIVITY_LIMIT);
    $st->execute([$gid]);
    $activity = array_map(fn ($a) => [
        'id' => (int) $a['id'],
        'by' => (int) $a['member_id'],
        'at' => (int) $a['at'],
    ] + json_decode($a['data'], true), $st->fetchAll());

    return [
        'group' => [
            'id' => $gid,
            'name' => $group['name'],
            'emoji' => $group['emoji'],
            'currency' => $group['currency'],
            'rates' => json_decode($group['rates'], true) ?: (object) [],
            'inviteToken' => $group['invite_token'],
            'isOwner' => (int) $group['owner_id'] === $uid,
            'version' => (int) $group['version'],
            'seq' => (int) $group['seq'],
            'features' => group_features($group),
            'tripStart' => $group['trip_start'],
            'tripEnd' => $group['trip_end'],
            'budget' => json_decode($group['budget'] ?: '{}') ?: (object) [],
            'kittyHolder' => $group['kitty_holder'] === null ? null : (int) $group['kitty_holder'],
            'closedAt' => (int) $group['closed_at'],
            'muted' => $muted,
        ],
        'meId' => $meId,
        'appOff' => switched_off(),
        'members' => $members,
        'expenses' => array_values($expenses),
        'later' => $later,
        'categories' => $categories,
        'mine' => my_things($db, $gid, $meId),
        'payments' => $payments,
        'notes' => $notes,
        'contacts' => $contacts,
        'checklist' => $checklist,
        'food' => $food,
        'plan' => $plan,
        'polls' => array_values($polls),
        'docs' => $docs,
        'activity' => $activity,
    ];
}

/** Note text with its line breaks kept. */
function note_body($value): string
{
    $s = trim(str_replace(["\r\n", "\r"], "\n", (string) $value));
    if ($s === '') fail('Please write something');
    if (mb_strlen($s) > NOTE_MAX) fail('Notes can be at most ' . NOTE_MAX . ' characters');
    return $s;
}

function find_note(PDO $db, array $group, $id): array
{
    $st = $db->prepare('SELECT * FROM se_notes WHERE id = ? AND group_id = ?');
    $st->execute([(int) $id, $group['id']]);
    $note = $st->fetch();
    if (!$note) fail('This note was deleted by someone else', 409);
    return $note;
}

/** Notes are changed by whoever added them, the group's creator or the system admin. */
function check_note_change(array $note, array $group, int $me, int $uid, $version, string $what = 'note'): void
{
    if ((int) $note['created_by'] !== $me && (int) $group['owner_id'] !== $uid && $me !== ADMIN_MEMBER) {
        fail("Only the person who added this $what or the group creator can change it", 403);
    }
    if ((int) $note['version'] !== (int) $version) fail("Someone else just changed this $what. Close it to see their version.", 409);
}

function find_contact(PDO $db, array $group, $id): array
{
    $st = $db->prepare('SELECT * FROM se_contacts WHERE id = ? AND group_id = ?');
    $st->execute([(int) $id, $group['id']]);
    $contact = $st->fetch();
    if (!$contact) fail('This contact was deleted by someone else', 409);
    return $contact;
}

/** A phone number as typed ("+91 98450 12345"): digits with spaces, dashes, dots or brackets. */
function clean_phone($value, bool $required): string
{
    $s = trim((string) preg_replace('/\s+/', ' ', (string) $value));
    if ($s === '') {
        if ($required) fail('Please enter a phone number');
        return '';
    }
    $digits = strlen((string) preg_replace('/\D/', '', $s));
    if (!preg_match('/^\+?[\d\s().-]{6,23}$/', $s) || $digits < 6 || $digits > 15) fail('Please check the phone number');
    return $s;
}

/** Features switched off for everyone by the system admin. */
function switched_off(bool $fresh = false): array
{
    static $off = null;
    if ($off === null || $fresh) {
        try {
            $off = array_values(array_intersect(SWITCHES, db()->query('SELECT name FROM se_switches_off')->fetchAll(PDO::FETCH_COLUMN)));
        } catch (Throwable $e) {
            $off = []; // table not made yet (cron before the first request)
        }
    }
    return $off;
}

function switch_on(string $name): bool
{
    return !in_array($name, switched_off(), true);
}

function require_switch(string $name): void
{
    if (!switch_on($name)) fail('This feature is turned off for now.', 403);
}

/** The trip tools a group has turned on and that aren't switched off for everyone. */
function group_features(array $group): array
{
    return array_values(array_diff(array_intersect(FEATURES, explode(',', (string) $group['features'])), switched_off()));
}

/** The id a phone gives a change it made, so a retry after a dropped connection never saves it twice. */
function client_id($value): ?string
{
    $s = strtolower((string) ($value ?? ''));
    return preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/', $s) ? $s : null;
}

/** Money still in the kitty: what was put in minus what was spent from it (group currency). */
function kitty_left(PDO $db, array $group): int
{
    $st = $db->prepare("SELECT COALESCE(SUM(amount), 0) FROM se_payments WHERE group_id = ? AND deleted = 0 AND kind = 'kitty_in' AND currency = ?");
    $st->execute([$group['id'], $group['currency']]);
    $in = (int) $st->fetchColumn();
    $st = $db->prepare('SELECT COALESCE(SUM(amount), 0) FROM se_expenses WHERE group_id = ? AND deleted = 0 AND kitty = 1 AND currency = ?');
    $st->execute([$group['id'], $group['currency']]);
    return $in - (int) $st->fetchColumn();
}

function optional_date($value): ?string
{
    $s = trim((string) ($value ?? ''));
    return $s === '' ? null : valid_date($s);
}

function valid_time($value): string
{
    $s = trim((string) ($value ?? ''));
    if ($s !== '' && !preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $s)) fail('Please check the time');
    return $s;
}

/** Multi-line text up to $max characters, line breaks kept. */
function long_text($value, int $max, string $what): string
{
    $s = trim(str_replace(["\r\n", "\r"], "\n", (string) ($value ?? '')));
    if (mb_strlen($s) > $max) fail("$what can be at most $max characters");
    return $s;
}

/** Polls are closed or deleted by whoever made them, the group's creator or the system admin. */
function check_manager(array $row, array $group, int $me, int $uid, string $what): void
{
    if ((int) $row['created_by'] !== $me && (int) $group['owner_id'] !== $uid && $me !== ADMIN_MEMBER) {
        fail("Only the person who made this $what or the group creator can do that", 403);
    }
}

/** A row of one of our per-group tables, or 409 when someone else deleted it. */
function find_row(PDO $db, string $table, array $group, $id, string $gone): array
{
    $st = $db->prepare("SELECT * FROM $table WHERE id = ? AND group_id = ?"); // $table is always a literal from this file
    $st->execute([(int) $id, $group['id']]);
    $row = $st->fetch();
    if (!$row) fail($gone, 409);
    return $row;
}

/** A web address (from Google Maps → Share, say), or '' when left empty. Nothing but http(s) is accepted. */
function web_link($value): string
{
    $s = trim(is_string($value) ? $value : '');
    if ($s === '') return '';
    if (strlen($s) > 1000 || !preg_match('~^https?://[^\s<>"]+$~i', $s) || !parse_url($s, PHP_URL_HOST)) fail('Please check the link. Copy it from Google Maps → Share.');
    return $s;
}

function doc_view(array $d): array
{
    $done = (int) $d['done'] && switch_on('doc_done'); // switched off: nothing is struck out with no way back
    return [
        'id' => (int) $d['id'],
        'title' => $d['title'],
        'kind' => $d['kind'],
        'from' => $d['day_from'],
        'to' => $d['day_to'],
        'time' => $d['time'],
        'planId' => $d['plan_id'] === null ? null : (int) $d['plan_id'],
        'private' => (bool) $d['private'],
        'mime' => $d['mime'],
        'size' => (int) $d['size'],
        'done' => $done,
        'doneBy' => $done && $d['done_by'] !== null ? (int) $d['done_by'] : null,
        'version' => (int) $d['version'],
        'by' => (int) $d['created_by'],
        'createdAt' => (int) $d['created_at'],
    ];
}

/** A document the caller may see: someone else's private one answers like a deleted one. */
function find_doc(PDO $db, array $group, int $me, $id, string $gone): array
{
    $row = find_row($db, 'se_docs', $group, $id, $gone);
    if ((int) $row['private'] && (int) $row['created_by'] !== $me) fail($gone, 409);
    return $row;
}

/** Shared documents are changed by whoever added them, the group's creator or the system admin. */
function check_doc_change(array $row, array $group, int $me, int $uid): void
{
    if ((int) $row['created_by'] !== $me && ((int) $row['private'] || ((int) $group['owner_id'] !== $uid && $me !== ADMIN_MEMBER))) {
        fail('Only the person who added this or the group creator can change it', 403);
    }
}

/**
 * Checks an uploaded file ({ data: base64 }) and saves it. Photos are re-saved as JPEG (at most
 * IMAGE_MAX_SIDE px), which also drops hidden data such as the GPS location; PDFs are kept as they are.
 * Returns [stored name, mime, size].
 */
function store_doc_file(int $groupId, $file): array
{
    $data = is_array($file) ? base64_decode((string) ($file['data'] ?? ''), true) : false;
    if ($data === false || $data === '') fail('Please choose a photo or PDF');
    if (strlen($data) > DOC_BYTES) fail('That file is too big. The limit is 10 MB.');
    $mime = (string) (new finfo(FILEINFO_MIME_TYPE))->buffer($data);
    if ($mime === 'application/pdf' && str_starts_with($data, '%PDF-')) {
        $ext = 'pdf';
    } elseif (in_array($mime, ['image/jpeg', 'image/png', 'image/webp', 'image/gif'], true)) {
        $img = @imagecreatefromstring($data);
        if (!$img) fail("That photo couldn't be read. Try a screenshot of it instead.");
        $w = imagesx($img);
        $h = imagesy($img);
        $scale = min(1, IMAGE_MAX_SIDE / max($w, $h));
        $nw = max(1, (int) round($w * $scale));
        $nh = max(1, (int) round($h * $scale));
        $out = imagecreatetruecolor($nw, $nh);
        imagefill($out, 0, 0, imagecolorallocate($out, 255, 255, 255)); // transparent PNGs get a white background
        imagecopyresampled($out, $img, 0, 0, 0, 0, $nw, $nh, $w, $h);
        ob_start();
        imagejpeg($out, null, 85);
        $data = (string) ob_get_clean();
        $ext = 'jpg';
        $mime = 'image/jpeg';
    } else {
        fail('Only photos (JPG, PNG) and PDFs can be added');
    }
    $base = se_files_dir();
    $dir = se_group_dir($groupId);
    if (!is_dir($dir) && !@mkdir($dir, 0700, true)) fail("Couldn't save the file. Please try again.", 500);
    if (!is_file("$base/.htaccess")) @file_put_contents("$base/.htaccess", "Require all denied\n");
    $name = bin2hex(random_bytes(16)) . '.' . $ext;
    if (@file_put_contents("$dir/$name", $data) === false) fail("Couldn't save the file. Please try again.", 500);
    return [$name, $mime, strlen($data)];
}

function idea_view(array $i): array
{
    return [
        'id' => (int) $i['id'],
        'body' => $i['body'],
        'app' => $i['app'],
        'priority' => (int) $i['priority'],
        'status' => $i['status'],
        'createdAt' => (int) $i['created_at'],
        'updatedAt' => (int) $i['updated_at'],
    ];
}

/**
 * Sets who a note tags. People already tagged keep their seen state, so an edit only notifies the newly
 * tagged; whoever does the tagging is never notified about themselves.
 */
function member_name(PDO $db, int $memberId): string
{
    if ($memberId === ADMIN_MEMBER) return 'System admin';
    $st = $db->prepare('SELECT COALESCE(u.name, m.name) FROM se_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?');
    $st->execute([$memberId]);
    return (string) ($st->fetchColumn() ?: 'Someone');
}

/** Returns the member ids that are newly tagged. */
function save_mentions(PDO $db, int $groupId, int $noteId, $ids, int $me): array
{
    $ids = array_values(array_unique(array_filter((array) $ids, 'is_int')));
    $st = $db->prepare('SELECT member_id FROM se_note_mentions WHERE note_id = ?');
    $st->execute([$noteId]);
    $old = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    $del = $db->prepare('DELETE FROM se_note_mentions WHERE note_id = ? AND member_id = ?');
    foreach (array_diff($old, $ids) as $m) $del->execute([$noteId, $m]);
    $ins = $db->prepare('INSERT INTO se_note_mentions (note_id, member_id, tagged_by, created_at, seen_at) VALUES (?, ?, ?, ?, ?)');
    $new = array_values(array_diff(array_intersect($ids, member_ids($db, $groupId, true)), $old));
    foreach ($new as $m) {
        $ins->execute([$noteId, $m, $me, time(), $m === $me ? time() : 0]);
    }
    return $new;
}

/** Validates the payer/split lists of an expense against the group's members. */
function check_people(array $list, string $key, array $memberIds, string $what): array
{
    $seen = [];
    $out = [];
    foreach ($list as $row) {
        $m = $row['m'] ?? null;
        if (!is_int($m) || !in_array($m, $memberIds, true) || isset($seen[$m])) fail("Please check who $what");
        $seen[$m] = true;
        $out[] = ['m' => $m, $key => $row[$key] ?? null];
    }
    return $out;
}

// ---------- actions ----------

if (isset(ACTION_SWITCH[$action])) require_switch(ACTION_SWITCH[$action]);

switch ($action) {
    case 'groups':
        $st = $db->prepare('SELECT g.id, g.name, g.emoji, g.currency, g.updated_at, g.closed_at, m.id AS me,
            (SELECT COUNT(*) FROM se_members x WHERE x.group_id = g.id AND x.removed = 0) AS members
            FROM se_members m JOIN se_groups g ON g.id = m.group_id
            WHERE m.user_id = ? AND m.removed = 0 ORDER BY g.updated_at DESC');
        $st->execute([$uid]);
        $groups = array_map(fn ($g) => [
            'id' => (int) $g['id'],
            'name' => $g['name'],
            'emoji' => $g['emoji'],
            'currency' => $g['currency'],
            'members' => (int) $g['members'],
            'updatedAt' => (int) $g['updated_at'],
            'closedAt' => (int) $g['closed_at'],
            'net' => (object) member_net($db, (int) $g['id'], (int) $g['me']),
        ], $st->fetchAll());
        reply(['groups' => $groups, 'appOff' => switched_off()]);

    case 'create_group':
        $name = clean_text($in['name'] ?? '', 60);
        $currency = clean_currency($in['currency'] ?? '') ?: $user['currency'];
        if ($name === '') fail('Please name the group');
        $guests = array_values(array_filter(array_map(fn ($n) => clean_text($n, 60), (array) ($in['guests'] ?? []))));
        if (count($guests) > 50) fail('That\'s a lot of people. Add at most 50 at once.');
        $db->beginTransaction();
        $db->prepare('INSERT INTO se_groups (name, emoji, currency, rates, invite_token, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$name, valid_emoji($in['emoji'] ?? ''), $currency, '{}', bin2hex(random_bytes(16)), $uid, time(), time()]);
        $gid = (int) $db->lastInsertId();
        $add = $db->prepare('INSERT INTO se_members (group_id, user_id, name, created_at) VALUES (?, ?, ?, ?)');
        $add->execute([$gid, $uid, $user['name'], time()]);
        $me = (int) $db->lastInsertId();
        foreach ($guests as $g) {
            $add->execute([$gid, null, $g, time()]);
        }
        log_activity($db, $gid, $me, ['type' => 'group_create', 'name' => $name]);
        $db->commit();
        reply(['groupId' => $gid]);

    case 'group':
        [$group, $me] = membership($db, (int) ($in['id'] ?? 0), $uid);
        if (isset($in['since']) && (int) $in['since'] === (int) $group['version']) {
            reply(['unchanged' => true, 'appOff' => switched_off()]);
        }
        reply(group_state($db, $group, $me, $uid));

    case 'update_group':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['id'] ?? 0), $uid, true);
        $name = array_key_exists('name', $in) ? clean_text($in['name'], 60) : $group['name'];
        $currency = array_key_exists('currency', $in) ? clean_currency($in['currency']) : $group['currency'];
        if ($name === '') fail('Please name the group');
        if ($currency === '') fail('Unknown currency');
        $rates = json_decode($group['rates'], true) ?: [];
        if (array_key_exists('rates', $in)) {
            $rates = [];
            foreach ((array) $in['rates'] as $cur => $rate) {
                $cur = clean_currency($cur);
                $rate = trim((string) $rate);
                if ($cur === '' || $cur === $currency || $rate === '') continue;
                if (!preg_match('/^\d{1,9}(\.\d{1,8})?$/', $rate) || (float) $rate <= 0) fail("Please check the rate for $cur");
                $rates[$cur] = $rate;
            }
        }
        $db->prepare('UPDATE se_groups SET name = ?, emoji = ?, currency = ?, rates = ? WHERE id = ?')
            ->execute([$name, valid_emoji($in['emoji'] ?? $group['emoji']), $currency, json_encode((object) $rates), $group['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'group_update', 'name' => $name]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_group':
        $db->beginTransaction();
        [$group] = membership($db, (int) ($in['id'] ?? 0), $uid, true);
        if ((int) $group['owner_id'] !== $uid) fail('Only the person who created the group can delete it', 403);
        $db->prepare('DELETE FROM se_groups WHERE id = ?')->execute([$group['id']]);
        $db->commit();
        se_remove_group_files((int) $group['id']);
        reply(['ok' => true]);

    case 'reset_invite':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['id'] ?? 0), $uid, true);
        $db->prepare('UPDATE se_groups SET invite_token = ? WHERE id = ?')->execute([bin2hex(random_bytes(16)), $group['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'invite_reset']);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'add_member':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $name = clean_text($in['name'] ?? '', 60);
        $upi = clean_upi($in['upi'] ?? '');
        if ($name === '') fail('Please enter a name');
        if ($upi === null) fail('That UPI ID doesn\'t look right (example: name@okaxis)');
        $db->prepare('INSERT INTO se_members (group_id, name, upi, created_at) VALUES (?, ?, ?, ?)')
            ->execute([$group['id'], $name, $upi === '' ? null : $upi, time()]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'member_add', 'name' => $name]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['memberId' => (int) $db->lastInsertId()]);

    case 'update_member':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('SELECT * FROM se_members WHERE id = ? AND group_id = ?');
        $st->execute([(int) ($in['memberId'] ?? 0), $group['id']]);
        $m = $st->fetch();
        if (!$m) fail('Member not found', 404);
        if ($m['user_id'] !== null) fail('People with an account edit their own name and UPI ID in their profile');
        $name = clean_text($in['name'] ?? $m['name'], 60);
        $upi = clean_upi($in['upi'] ?? ($m['upi'] ?? ''));
        if ($name === '') fail('Please enter a name');
        if ($upi === null) fail('That UPI ID doesn\'t look right (example: name@okaxis)');
        $db->prepare('UPDATE se_members SET name = ?, upi = ? WHERE id = ?')->execute([$name, $upi === '' ? null : $upi, $m['id']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'remove_member':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('SELECT m.*, COALESCE(u.name, m.name) AS display FROM se_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ? AND m.group_id = ? AND m.removed = 0');
        $st->execute([(int) ($in['memberId'] ?? 0), $group['id']]);
        $m = $st->fetch();
        if (!$m) fail('Member not found', 404);
        if ((int) $m['user_id'] === (int) $group['owner_id']) fail('The group creator can\'t be removed');
        if (member_net($db, (int) $group['id'], (int) $m['id'])) fail("{$m['display']} still has an unsettled balance. Settle up first.");
        $db->prepare('UPDATE se_members SET removed = 1 WHERE id = ?')->execute([$m['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'member_remove', 'name' => $m['display']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_expense':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $desc = clean_text($in['desc'] ?? '', 80);
        $currency = clean_currency($in['currency'] ?? '');
        $amount = valid_amount($in['amount'] ?? null);
        $date = valid_date($in['date'] ?? '');
        $category = clean_category($db, $gid, $in['category'] ?? '');
        $type = (string) ($in['splitType'] ?? '');
        if ($desc === '') fail('Please add a description');
        if ($currency === '') fail('Unknown currency');
        $kitty = !empty($in['kitty']);
        if ($kitty) require_switch('kitty');

        $id = (int) ($in['id'] ?? 0);
        $cid = $id ? null : client_id($in['clientId'] ?? null);
        if ($cid) {
            // Sent again after a dropped connection: it's already saved.
            $st = $db->prepare('SELECT id FROM se_expenses WHERE group_id = ? AND client_id = ?');
            $st->execute([$gid, $cid]);
            $saved = $st->fetchColumn();
            if ($saved) {
                $db->commit();
                reply(['expenseId' => (int) $saved]);
            }
        }
        $existing = null;
        if ($id) {
            $st = $db->prepare('SELECT * FROM se_expenses WHERE id = ? AND group_id = ? AND deleted = 0');
            $st->execute([$id, $gid]);
            $existing = $st->fetch();
            if (!$existing) fail('This expense was deleted by someone else', 409);
            if ((int) $existing['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this expense. Reload to see their changes.', 409);
        }
        // New expenses may only involve current members; edits may keep people who were removed since.
        $allowed = member_ids($db, $gid, !$existing);
        $payers = check_people((array) ($in['payers'] ?? []), 'a', $allowed, 'paid');
        if (!$payers) fail('Please choose who paid');
        foreach ($payers as $p) {
            if (!is_int($p['a']) || $p['a'] <= 0) fail('Each payer needs an amount');
        }
        if (array_sum(array_column($payers, 'a')) !== $amount) fail('What each person paid must add up to the total');
        if ($kitty) {
            if ($group['kitty_holder'] === null) fail('Choose who holds the kitty first');
            $holders = [(int) $group['kitty_holder']];
            if ($existing && $existing['kitty']) {
                // An older kitty expense stays with whoever held the kitty back then.
                $st = $db->prepare('SELECT member_id FROM se_expense_payers WHERE expense_id = ?');
                $st->execute([$id]);
                $holders = array_merge($holders, array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN)));
            }
            if (count($payers) !== 1 || !in_array($payers[0]['m'], $holders, true)) fail('A kitty expense is paid by the kitty holder');
            if ($currency !== $group['currency']) fail('The kitty is kept in ' . $group['currency']);
        }
        $split = check_people((array) ($in['split'] ?? []), 'w', $allowed, 'this is split with');
        $seq = $existing ? (int) $existing['seq'] : (int) $group['seq'];
        $shares = allocate($amount, $type, $split, $seq);

        // The group's note; kept when it isn't sent (older app versions) or notes are switched off.
        $note = array_key_exists('note', $in) && switch_on('expense_notes') ? long_text($in['note'], EXPENSE_NOTE_MAX, 'A note') : (string) ($existing['note'] ?? '');
        $inBudget = array_key_exists('inBudget', $in) ? !empty($in['inBudget']) : (!$existing || $existing['in_budget']);

        // Part paid now, the rest later: a new pay-later item, or a payment towards one.
        $now = time();
        $laterId = $existing ? $existing['later_id'] : ($in['laterId'] ?? null);
        $laterRow = null;
        if ($laterId !== null) {
            $st = $db->prepare('SELECT * FROM se_later WHERE id = ? AND group_id = ?');
            $st->execute([(int) $laterId, $gid]);
            $laterRow = $st->fetch() ?: null;
            if (!$existing && $laterRow) require_switch('later');
            if ($laterRow && $laterRow['currency'] !== $currency) fail("This is part of a pay-later item kept in {$laterRow['currency']}");
        }
        $laterId = $laterRow ? (int) $laterRow['id'] : null; // the item was removed meanwhile: keep it as an ordinary expense
        $rest = 0;
        if (!$laterRow && is_array($in['later'] ?? null)) {
            require_switch('later');
            $full = later_total($in['later']['total'] ?? null, $amount);
            $due = optional_date($in['later']['due'] ?? '');
            $db->prepare('INSERT INTO se_later (group_id, title, currency, total, due, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $desc, $currency, $full, $due, $me, $now, $now]);
            $laterId = (int) $db->lastInsertId();
            $rest = $full - $amount;
        }

        if ($existing) {
            $db->prepare('UPDATE se_expenses SET note = ?, later_id = ?, in_budget = ?, description = ?, currency = ?, amount = ?, spent_on = ?, category = ?, split_type = ?, kitty = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
                ->execute([$note, $laterId, $inBudget ? 1 : 0, $desc, $currency, $amount, $date, $category, $type, $kitty ? 1 : 0, $me, $now, $id]);
            $db->prepare('DELETE FROM se_expense_payers WHERE expense_id = ?')->execute([$id]);
            $db->prepare('DELETE FROM se_expense_shares WHERE expense_id = ?')->execute([$id]);
        } else {
            $db->prepare('INSERT INTO se_expenses (group_id, note, later_id, in_budget, description, currency, amount, spent_on, category, split_type, kitty, client_id, seq, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $note, $laterId, $inBudget ? 1 : 0, $desc, $currency, $amount, $date, $category, $type, $kitty ? 1 : 0, $cid, $seq, $me, $me, $now, $now]);
            $id = (int) $db->lastInsertId();
            $db->prepare('UPDATE se_groups SET seq = seq + 1 WHERE id = ?')->execute([$gid]);
        }
        $ins = $db->prepare('INSERT INTO se_expense_payers (expense_id, member_id, amount) VALUES (?, ?, ?)');
        foreach ($payers as $p) $ins->execute([$id, $p['m'], $p['a']]);
        $ins = $db->prepare('INSERT INTO se_expense_shares (expense_id, member_id, amount, weight) VALUES (?, ?, ?, ?)');
        foreach ($shares as $s) $ins->execute([$id, $s['m'], $s['a'], $s['w']]);
        if (array_key_exists('myNote', $in) && $me !== ADMIN_MEMBER && switch_on('expense_notes')) {
            save_my_note($db, $id, $me, long_text($in['myNote'], EXPENSE_NOTE_MAX, 'A note'));
        }
        log_activity($db, $gid, $me, ['type' => $existing ? 'expense_edit' : 'expense_add', 'desc' => $desc, 'currency' => $currency, 'amount' => $amount] + ($rest ? ['rest' => $rest] : []));
        bump($db, $gid);
        $db->commit();
        if (!$existing) {
            $paid = array_column($payers, 'a', 'm');
            $owe = array_filter(array_column($shares, 'a', 'm'));
            $who = member_name($db, $me);
            $total = push_money($amount, $currency);
            push_notify($db, $group, array_merge(array_keys($paid), array_keys($owe)), $me, 'money', function (int $m) use ($paid, $owe, $who, $desc, $total, $currency, $kitty, $gid) {
                $parts = [];
                if (isset($owe[$m])) $parts[] = 'your share ' . push_money($owe[$m], $currency);
                if (isset($paid[$m]) && !$kitty) $parts[] = 'you paid ' . push_money($paid[$m], $currency);
                return ['body' => "$who added “{$desc}” $total" . ($kitty ? ' from the kitty' : '') . ($parts ? ' · ' . implode(' · ', $parts) : ''), 'url' => "/spliteasy/g/$gid"];
            });
        }
        reply(['expenseId' => $id]);

    case 'delete_expense':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('SELECT * FROM se_expenses WHERE id = ? AND group_id = ? AND deleted = 0');
        $st->execute([(int) ($in['id'] ?? 0), $group['id']]);
        $e = $st->fetch();
        if (!$e) fail('This expense was already deleted', 409);
        if ((int) $e['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this expense. Reload to see their changes.', 409);
        $db->prepare('UPDATE se_expenses SET deleted = 1, updated_by = ?, updated_at = ? WHERE id = ?')->execute([$me, time(), $e['id']]);
        $db->prepare('DELETE FROM se_expense_notes WHERE expense_id = ?')->execute([$e['id']]);
        if ($e['later_id'] !== null) {
            // The last payment towards a pay-later item takes the item with it.
            $db->prepare('DELETE FROM se_later WHERE id = ? AND NOT EXISTS (SELECT 1 FROM se_expenses WHERE later_id = ? AND deleted = 0)')->execute([$e['later_id'], $e['later_id']]);
        }
        log_activity($db, (int) $group['id'], $me, ['type' => 'expense_delete', 'desc' => $e['description'], 'currency' => $e['currency'], 'amount' => (int) $e['amount']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_my_note': // the caller's own note on a shared expense: nobody else sees it, and the expense itself isn't touched
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        if ($me === ADMIN_MEMBER) fail('Only members can keep private notes here', 403);
        $st = $db->prepare('SELECT id FROM se_expenses WHERE id = ? AND group_id = ? AND deleted = 0');
        $st->execute([(int) ($in['id'] ?? 0), $group['id']]);
        $eid = (int) $st->fetchColumn();
        if (!$eid) fail('This expense was deleted', 404);
        save_my_note($db, $eid, $me, long_text($in['note'] ?? '', EXPENSE_NOTE_MAX, 'A note'));
        bump_quiet($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_category': // add one (no id), or rename one; anyone in the group can
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $name = clean_text($in['name'] ?? '', 24);
        if ($name === '') fail('Please name the category');
        $emoji = trim((string) ($in['emoji'] ?? ''));
        $emoji = $emoji === '' ? '🏷️' : valid_emoji($emoji);
        $id = (int) ltrim((string) ($in['id'] ?? ''), 'c');
        $row = $id ? find_row($db, 'se_categories', $group, $id, 'This category was already deleted') : null;
        $st = $db->prepare('SELECT id, name FROM se_categories WHERE group_id = ?');
        $st->execute([$gid]);
        $all = $st->fetchAll();
        $taken = array_map(fn ($c) => mb_strtolower($c['name']), array_filter($all, fn ($c) => (int) $c['id'] !== $id));
        if (in_array(mb_strtolower($name), array_merge(CATEGORIES, $taken), true)) fail('There is already a category with that name');
        if ($row) {
            $db->prepare('UPDATE se_categories SET name = ?, emoji = ? WHERE id = ?')->execute([$name, $emoji, $id]);
            log_activity($db, $gid, $me, ['type' => 'category_edit', 'name' => $name, 'emoji' => $emoji, 'was' => $row['name']]);
        } else {
            if (count($all) >= CATEGORIES_MAX) fail('A group can have at most ' . CATEGORIES_MAX . ' categories of its own');
            $db->prepare('INSERT INTO se_categories (group_id, name, emoji, created_by, created_at) VALUES (?, ?, ?, ?, ?)')->execute([$gid, $name, $emoji, $me, time()]);
            $id = (int) $db->lastInsertId();
            log_activity($db, $gid, $me, ['type' => 'category_add', 'name' => $name, 'emoji' => $emoji]);
        }
        bump($db, $gid);
        $db->commit();
        reply(['categoryId' => "c$id"]);

    case 'delete_category': // its expenses stay, with no category
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $row = find_row($db, 'se_categories', $group, (int) ltrim((string) ($in['id'] ?? ''), 'c'), 'This category was already deleted');
        $cat = "c{$row['id']}";
        $db->prepare("UPDATE se_expenses SET category = '' WHERE group_id = ? AND category = ?")->execute([$gid, $cat]);
        $db->prepare("UPDATE se_private SET category = '' WHERE group_id = ? AND category = ?")->execute([$gid, $cat]);
        $b = json_decode($group['budget'] ?: '{}', true) ?: [];
        if (isset($b['cats'][$cat]) || in_array($cat, $b['skip'] ?? [], true)) {
            unset($b['cats'][$cat]);
            $skip = array_values(array_diff($b['skip'] ?? [], [$cat]));
            $budget = json_encode(['total' => $b['total'] ?? 0, 'cats' => (object) ($b['cats'] ?? [])] + ($skip ? ['skip' => $skip] : []));
            $db->prepare('UPDATE se_groups SET budget = ? WHERE id = ?')->execute([$budget, $gid]);
        }
        $db->prepare('DELETE FROM se_categories WHERE id = ?')->execute([$row['id']]);
        log_activity($db, $gid, $me, ['type' => 'category_delete', 'name' => $row['name'], 'emoji' => $row['emoji']]);
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'save_later': // change the title, full price or due date; items start with an expense (save_expense + later)
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_row($db, 'se_later', $group, $in['id'] ?? 0, 'This was already removed from Pay later');
        if ((int) $row['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this. Close it to see their version.', 409);
        $title = clean_text($in['title'] ?? '', 80);
        if ($title === '') fail('Please add a name');
        $total = later_total($in['total'] ?? null, later_paid($db, (int) $row['id']));
        $due = optional_date($in['due'] ?? '');
        $db->prepare('UPDATE se_later SET title = ?, total = ?, due = ?, version = version + 1, updated_at = ? WHERE id = ?')->execute([$title, $total, $due, time(), $row['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'later_edit', 'desc' => $title, 'currency' => $row['currency'], 'amount' => $total]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_later': // nothing more to pay: what was paid stays as ordinary expenses
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_row($db, 'se_later', $group, $in['id'] ?? 0, 'This was already removed from Pay later');
        $rest = max(0, (int) $row['total'] - later_paid($db, (int) $row['id']));
        $db->prepare('UPDATE se_expenses SET later_id = NULL WHERE later_id = ?')->execute([$row['id']]);
        $db->prepare('DELETE FROM se_later WHERE id = ?')->execute([$row['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'later_delete', 'desc' => $row['title'], 'currency' => $row['currency'], 'amount' => $rest]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_private': // "only me": no activity, no notification, nothing anyone else can see
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        if ($me === ADMIN_MEMBER) fail('Only members can keep private expenses here', 403);
        $gid = (int) $group['id'];
        $desc = clean_text($in['desc'] ?? '', 80);
        $currency = clean_currency($in['currency'] ?? '');
        $amount = valid_amount($in['amount'] ?? null);
        $date = valid_date($in['date'] ?? '');
        $category = clean_category($db, $gid, $in['category'] ?? '');
        if ($desc === '') fail('Please add a description');
        if ($currency === '') fail('Unknown currency');
        $id = (int) ($in['id'] ?? 0);
        $note = array_key_exists('note', $in) && switch_on('expense_notes') ? long_text($in['note'], EXPENSE_NOTE_MAX, 'A note') : null;
        if ($id) {
            $st = $db->prepare('SELECT id FROM se_private WHERE id = ? AND group_id = ? AND member_id = ?');
            $st->execute([$id, $gid, $me]);
            if (!$st->fetchColumn()) fail('This expense no longer exists', 404);
            $db->prepare('UPDATE se_private SET note = COALESCE(?, note), description = ?, currency = ?, amount = ?, spent_on = ?, category = ?, updated_at = ? WHERE id = ?')
                ->execute([$note, $desc, $currency, $amount, $date, $category, time(), $id]);
        } else {
            $cid = client_id($in['clientId'] ?? null);
            if ($cid) {
                $st = $db->prepare('SELECT id FROM se_private WHERE group_id = ? AND member_id = ? AND client_id = ?');
                $st->execute([$gid, $me, $cid]);
                $saved = $st->fetchColumn();
                if ($saved) {
                    $db->commit();
                    reply(['privateId' => (int) $saved]);
                }
            }
            $st = $db->prepare('SELECT COUNT(*) FROM se_private WHERE member_id = ?');
            $st->execute([$me]);
            if ((int) $st->fetchColumn() >= PRIVATE_MAX) fail('You have too many private expenses here. Delete some old ones first.');
            $db->prepare('INSERT INTO se_private (group_id, member_id, note, description, currency, amount, spent_on, category, client_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $me, $note ?? '', $desc, $currency, $amount, $date, $category, $cid, time(), time()]);
            $id = (int) $db->lastInsertId();
        }
        bump_quiet($db, $gid);
        $db->commit();
        reply(['privateId' => $id]);

    case 'delete_private':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('DELETE FROM se_private WHERE id = ? AND group_id = ? AND member_id = ?');
        $st->execute([(int) ($in['id'] ?? 0), $group['id'], $me]);
        if (!$st->rowCount()) fail('This expense was already deleted', 404);
        bump_quiet($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'my_budget': // a limit only its owner sees, in the group currency; 0 removes it
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        if ($me === ADMIN_MEMBER) fail('Only members can set a personal budget here', 403);
        $amount = $in['amount'] ?? null;
        if (!is_int($amount) || $amount < 0 || $amount > MAX_AMOUNT) fail('Please check the budget');
        $db->prepare('UPDATE se_members SET my_budget = ? WHERE id = ?')->execute([$amount, $me]);
        bump_quiet($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_payment':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $cid = client_id($in['clientId'] ?? null);
        if ($cid) {
            $st = $db->prepare('SELECT id FROM se_payments WHERE group_id = ? AND client_id = ?');
            $st->execute([$gid, $cid]);
            $saved = $st->fetchColumn();
            if ($saved) {
                $db->commit();
                reply(['paymentId' => (int) $saved]);
            }
        }
        $kind = (string) ($in['kind'] ?? '');
        if (!in_array($kind, ['', 'kitty_in'], true)) fail('Unknown kind of payment');
        if ($kind === 'kitty_in') require_switch('kitty');
        $active = member_ids($db, $gid, true);
        $from = $in['from'] ?? null;
        $to = $in['to'] ?? null;
        // Money into the kitty goes to its holder, who may also be putting in their own share.
        if (!is_int($from) || !is_int($to) || !in_array($from, $active, true) || !in_array($to, $active, true) || ($from === $to && $kind === '')) {
            fail('Please choose who paid whom');
        }
        $currency = clean_currency($in['currency'] ?? '');
        if ($currency === '') fail('Unknown currency');
        if ($kind === 'kitty_in') {
            if ($group['kitty_holder'] === null || $to !== (int) $group['kitty_holder']) fail('Money for the kitty goes to the kitty holder');
            if ($currency !== $group['currency']) fail('The kitty is kept in ' . $group['currency']);
        }
        $amount = valid_amount($in['amount'] ?? null);
        $date = valid_date($in['date'] ?? '');
        $note = clean_text($in['note'] ?? '', 80);
        $db->prepare('INSERT INTO se_payments (group_id, from_member, to_member, currency, amount, paid_on, note, kind, client_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$gid, $from, $to, $currency, $amount, $date, $note, $kind, $cid, $me, time()]);
        $pid = (int) $db->lastInsertId();
        log_activity($db, $gid, $me, ['type' => 'payment_add', 'kind' => $kind, 'from' => $from, 'to' => $to, 'currency' => $currency, 'amount' => $amount]);
        bump($db, $gid);
        $db->commit();
        $who = member_name($db, $me);
        $fromName = member_name($db, $from);
        $toName = member_name($db, $to);
        $amt = push_money($amount, $currency);
        push_notify($db, $group, [$from, $to], $me, 'money', function (int $m) use ($kind, $from, $to, $me, $who, $fromName, $toName, $amt, $gid) {
            $url = "/spliteasy/g/$gid?tab=balances";
            if ($kind === 'kitty_in') {
                if ($m === $to && $m !== $from) return ['body' => "$fromName put $amt in the kitty", 'url' => $url];
                return $m === $from ? ['body' => "$who recorded $amt from you into the kitty", 'url' => $url] : null;
            }
            if ($m === $to) return ['body' => $me === $from ? "$fromName paid you $amt" : "$who recorded that $fromName paid you $amt", 'url' => $url];
            return ['body' => $me === $to ? "$toName recorded that you paid them $amt" : "$who recorded that you paid $toName $amt", 'url' => $url];
        });
        reply(['paymentId' => $pid]);

    case 'delete_payment':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('SELECT * FROM se_payments WHERE id = ? AND group_id = ? AND deleted = 0');
        $st->execute([(int) ($in['id'] ?? 0), $group['id']]);
        $p = $st->fetch();
        if (!$p) fail('This payment was already deleted', 409);
        $db->prepare('UPDATE se_payments SET deleted = 1 WHERE id = ?')->execute([$p['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'payment_delete', 'kind' => $p['kind'], 'from' => (int) $p['from_member'], 'to' => (int) $p['to_member'], 'currency' => $p['currency'], 'amount' => (int) $p['amount']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_note':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $body = note_body($in['body'] ?? '');
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            check_note_change(find_note($db, $group, $id), $group, $me, $uid, $in['version'] ?? 0);
            $db->prepare('UPDATE se_notes SET body = ?, version = version + 1, updated_at = ? WHERE id = ?')->execute([$body, time(), $id]);
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_notes WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= NOTES_PER_GROUP) fail('This group is full of notes. Delete some old ones first.');
            $db->prepare('INSERT INTO se_notes (group_id, body, pinned, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $body, empty($in['pinned']) ? 0 : 1, $me, time(), time()]);
        }
        $noteId = $id ?: (int) $db->lastInsertId();
        $tagged = save_mentions($db, $gid, $noteId, $in['mentions'] ?? [], $me);
        log_activity($db, $gid, $me, ['type' => $id ? 'note_edit' : 'note_add']);
        bump($db, $gid);
        $db->commit();
        if ($tagged) {
            $snippet = mb_strimwidth(preg_replace('/\s+/u', ' ', $body), 0, 120, '…');
            $who = preg_match('/(^|[^\p{L}\p{N}])@(all|everyone)(?![\p{L}\p{N}])/iu', $body) ? 'everyone' : 'you';
            push_notify($db, $group, $tagged, $me, 'tags', ['body' => member_name($db, $me) . " tagged {$who} in a note: “{$snippet}”", 'url' => "/spliteasy/g/$gid?tab=notes&note=$noteId", 'tag' => "note-$noteId"]);
        }
        reply(['ok' => true]);

    case 'pin_note':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $note = find_note($db, $group, $in['id'] ?? 0);
        $pinned = empty($in['pinned']) ? 0 : 1;
        if ((int) $note['pinned'] !== $pinned) {
            $db->prepare('UPDATE se_notes SET pinned = ? WHERE id = ?')->execute([$pinned, $note['id']]);
            log_activity($db, (int) $group['id'], $me, ['type' => $pinned ? 'note_pin' : 'note_unpin']);
            bump($db, (int) $group['id']);
        }
        $db->commit();
        reply(['ok' => true]);

    case 'delete_note':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $note = find_note($db, $group, $in['id'] ?? 0);
        check_note_change($note, $group, $me, $uid, $in['version'] ?? 0);
        $db->prepare('DELETE FROM se_notes WHERE id = ?')->execute([$note['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'note_delete']);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_contact':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $name = clean_text($in['name'] ?? '', 60);
        if ($name === '') fail('Please enter a name');
        $kind = in_array($in['kind'] ?? '', CONTACT_KINDS, true) ? $in['kind'] : 'other';
        $phone = clean_phone($in['phone'] ?? '', true);
        $phone2 = clean_phone($in['phone2'] ?? '', false);
        $info = clean_text($in['info'] ?? '', 200);
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            check_note_change(find_contact($db, $group, $id), $group, $me, $uid, $in['version'] ?? 0, 'contact');
            $db->prepare('UPDATE se_contacts SET name = ?, kind = ?, phone = ?, phone2 = ?, info = ?, version = version + 1, updated_at = ? WHERE id = ?')
                ->execute([$name, $kind, $phone, $phone2, $info, time(), $id]);
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_contacts WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= CONTACTS_PER_GROUP) fail('This group has too many contacts. Delete some old ones first.');
            $db->prepare('INSERT INTO se_contacts (group_id, name, kind, phone, phone2, info, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $name, $kind, $phone, $phone2, $info, $me, time(), time()]);
        }
        log_activity($db, $gid, $me, ['type' => $id ? 'contact_edit' : 'contact_add', 'name' => $name]);
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_contact':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $contact = find_contact($db, $group, $in['id'] ?? 0);
        check_note_change($contact, $group, $me, $uid, $in['version'] ?? 0, 'contact');
        $db->prepare('DELETE FROM se_contacts WHERE id = ?')->execute([$contact['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'contact_delete', 'name' => $contact['name']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    // ---------- trip tools ----------

    case 'trip_settings':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $before = group_features($group);
        $features = array_key_exists('features', $in) ? array_values(array_diff(array_intersect(FEATURES, (array) $in['features']), switched_off())) : $before;
        // Tools switched off for everyone keep this group's own choice for when they come back.
        $kept = array_values(array_intersect(explode(',', (string) $group['features']), FEATURES, switched_off()));
        $start = array_key_exists('tripStart', $in) ? optional_date($in['tripStart']) : $group['trip_start'];
        $end = array_key_exists('tripEnd', $in) ? optional_date($in['tripEnd']) : $group['trip_end'];
        if ($start && $end && $end < $start) fail("The trip can't end before it starts");
        if ($start && $end && (strtotime($end) - strtotime($start)) > 366 * 86400) fail('A trip can be at most a year long');
        $budget = $group['budget'];
        if (array_key_exists('budget', $in)) {
            $b = (array) $in['budget'];
            $total = $b['total'] ?? 0;
            if (!is_int($total) || $total < 0 || $total > MAX_AMOUNT) fail('Please check the budget');
            $cats = [];
            $known = array_merge(CATEGORIES, own_categories($db, $gid));
            foreach ((array) ($b['cats'] ?? []) as $c => $v) {
                if (!in_array($c, $known, true)) continue;
                if (!is_int($v) || $v < 0 || $v > MAX_AMOUNT) fail('Please check the category budgets');
                if ($v > 0) $cats[$c] = $v;
            }
            // Categories left out of the budget (older app versions don't send the list: keep it).
            $skip = array_key_exists('skip', $b) ? (array) $b['skip'] : (json_decode($group['budget'] ?: '{}', true)['skip'] ?? []);
            $skip = array_values(array_intersect($known, $skip));
            $budget = json_encode(['total' => $total, 'cats' => (object) $cats] + ($skip ? ['skip' => $skip] : []));
            if ($budget !== $group['budget']) require_switch('budget');
        }
        $holder = $group['kitty_holder'] === null ? null : (int) $group['kitty_holder'];
        $newHolder = $holder;
        if (array_key_exists('kittyHolder', $in) && $in['kittyHolder'] !== $holder) {
            $h = $in['kittyHolder'];
            require_switch('kitty');
            if (!is_int($h) || !in_array($h, member_ids($db, $gid, true), true)) fail('Please choose who holds the kitty');
            $newHolder = $h;
            $left = $holder === null ? 0 : kitty_left($db, $group);
            if ($left > 0) {
                // The old holder hands the cash over: recorded as a payment so everyone's balance stays right.
                $db->prepare("INSERT INTO se_payments (group_id, from_member, to_member, currency, amount, paid_on, note, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, 'Kitty handed over', 'kitty_move', ?, ?)")
                    ->execute([$gid, $holder, $newHolder, $group['currency'], $left, date('Y-m-d'), $me, time()]);
            }
            log_activity($db, $gid, $me, ['type' => 'kitty_holder', 'holder' => $newHolder, 'from' => $holder, 'currency' => $group['currency'], 'amount' => $left]);
        }
        $db->prepare('UPDATE se_groups SET features = ?, trip_start = ?, trip_end = ?, budget = ?, kitty_holder = ? WHERE id = ?')
            ->execute([implode(',', array_merge($features, $kept)), $start, $end, $budget, $newHolder, $gid]);
        $on = array_values(array_diff($features, $before));
        $off = array_values(array_diff($before, $features));
        if ($on || $off || $start !== $group['trip_start'] || $end !== $group['trip_end'] || $budget !== $group['budget']) {
            log_activity($db, $gid, $me, ['type' => 'trip_tools', 'on' => $on, 'off' => $off]);
        }
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'close_group':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['id'] ?? 0), $uid, true);
        $closed = !empty($in['closed']);
        if ($closed) require_switch('close');
        // Shared documents the person closing the trip chose to delete: only the ones they saw listed, and only
        // those they may delete anyway. "Only me" documents are never touched, not even their own.
        $files = [];
        if ($closed && !empty($in['deleteDocs'])) {
            require_switch('docs');
            require_switch('doc_done');
            $ids = array_map('intval', array_filter((array) $in['deleteDocs'], 'is_int'));
            $st = $db->prepare('SELECT * FROM se_docs WHERE group_id = ? AND private = 0');
            $st->execute([$group['id']]);
            foreach ($st->fetchAll() as $d) {
                if (!in_array((int) $d['id'], $ids, true)) continue;
                if ((int) $d['created_by'] !== $me && (int) $group['owner_id'] !== $uid && $me !== ADMIN_MEMBER) continue;
                $db->prepare('DELETE FROM se_docs WHERE id = ?')->execute([$d['id']]);
                $files[] = $d['file'];
            }
            if ($files) log_activity($db, (int) $group['id'], $me, ['type' => 'docs_delete', 'count' => count($files)]);
        }
        $db->prepare('UPDATE se_groups SET closed_at = ? WHERE id = ?')->execute([$closed ? time() : 0, $group['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => $closed ? 'trip_close' : 'trip_reopen']);
        bump($db, (int) $group['id']);
        $db->commit();
        foreach ($files as $f) se_remove_file((int) $group['id'], $f);
        reply(['ok' => true, 'docsDeleted' => count($files)]);

    case 'save_item':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $text = clean_text($in['text'] ?? '', 120);
        if ($text === '') fail('Please write the item');
        $kind = ($in['kind'] ?? '') === 'todo' ? 'todo' : 'pack';
        $assignee = $in['assignee'] ?? null;
        if ($assignee !== null && (!is_int($assignee) || !in_array($assignee, member_ids($db, $gid, true), true))) fail("Please choose who it's for");
        $id = (int) ($in['id'] ?? 0);
        $before = null;
        if ($id) {
            $before = find_row($db, 'se_checklist', $group, $id, 'This item was deleted by someone else');
            $db->prepare('UPDATE se_checklist SET text = ?, kind = ?, assignee = ?, updated_at = ? WHERE id = ?')->execute([$text, $kind, $assignee, time(), $id]);
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_checklist WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= CHECKLIST_MAX) fail('The checklist is full. Delete some done items first.');
            $db->prepare('INSERT INTO se_checklist (group_id, text, kind, assignee, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $text, $kind, $assignee, $me, time(), time()]);
        }
        bump($db, $gid);
        $db->commit();
        if ($assignee !== null && (!$before || (int) $before['assignee'] !== $assignee)) {
            push_notify($db, $group, [$assignee], $me, 'items', ['body' => member_name($db, $me) . " put “{$text}” on the checklist for you", 'url' => "/spliteasy/g/$gid?tab=trip&view=checklist"]);
        }
        reply(['ok' => true]);

    case 'toggle_item':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $item = find_row($db, 'se_checklist', $group, $in['id'] ?? 0, 'This item was deleted by someone else');
        $done = !empty($in['done']);
        $db->prepare('UPDATE se_checklist SET done = ?, done_by = ?, updated_at = ? WHERE id = ?')->execute([$done ? 1 : 0, $done ? $me : null, time(), $item['id']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_item':
        $db->beginTransaction();
        [$group] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $item = find_row($db, 'se_checklist', $group, $in['id'] ?? 0, 'This item was already deleted');
        $db->prepare('DELETE FROM se_checklist WHERE id = ?')->execute([$item['id']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_food':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $dish = clean_text($in['dish'] ?? '', 80);
        if ($dish === '') fail('Please write the dish');
        $place = clean_text($in['place'] ?? '', 100);
        $link = web_link($in['link'] ?? '');
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            $row = find_row($db, 'se_food', $group, $id, 'This dish was deleted by someone else');
            if ((int) $row['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this dish. Close it to see their version.', 409);
            $db->prepare('UPDATE se_food SET dish = ?, place = ?, link = ?, version = version + 1, updated_at = ? WHERE id = ?')->execute([$dish, $place, $link, time(), $id]);
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_food WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= FOOD_MAX) fail('The food list is full. Delete some dishes first.');
            $db->prepare('INSERT INTO se_food (group_id, dish, place, link, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $dish, $place, $link, $me, time(), time()]);
            log_activity($db, $gid, $me, ['type' => 'food_add', 'dish' => $dish]);
        }
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'toggle_food':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_row($db, 'se_food', $group, $in['id'] ?? 0, 'This dish was deleted by someone else');
        $done = !empty($in['done']);
        $db->prepare('UPDATE se_food SET done = ?, done_by = ?, updated_at = ? WHERE id = ?')->execute([$done ? 1 : 0, $done ? $me : null, time(), $row['id']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_food':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_row($db, 'se_food', $group, $in['id'] ?? 0, 'This dish was already deleted');
        $db->prepare('DELETE FROM se_food WHERE id = ?')->execute([$row['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'food_delete', 'dish' => $row['dish']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_plan':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $day = valid_date($in['day'] ?? '');
        $time = valid_time($in['time'] ?? '');
        $title = clean_text($in['title'] ?? '', 100);
        if ($title === '') fail("Please say what's planned");
        $place = clean_text($in['place'] ?? '', 200);
        $details = long_text($in['details'] ?? '', 500, 'Details');
        $contact = $in['contactId'] ?? null;
        if ($contact !== null) {
            $st = $db->prepare('SELECT id FROM se_contacts WHERE id = ? AND group_id = ?');
            $st->execute([is_int($contact) ? $contact : 0, $gid]);
            $contact = $st->fetchColumn() ? (int) $contact : null;
        }
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            $row = find_row($db, 'se_plan', $group, $id, 'This plan was deleted by someone else');
            if ((int) $row['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this plan. Close it to see their version.', 409);
            $db->prepare('UPDATE se_plan SET day = ?, time = ?, title = ?, place = ?, contact_id = ?, details = ?, version = version + 1, updated_at = ? WHERE id = ?')
                ->execute([$day, $time, $title, $place, $contact, $details, time(), $id]);
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_plan WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= PLAN_MAX) fail('The plan is full. Delete some old items first.');
            $db->prepare('INSERT INTO se_plan (group_id, day, time, title, place, contact_id, details, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $day, $time, $title, $place, $contact, $details, $me, time(), time()]);
        }
        log_activity($db, $gid, $me, ['type' => $id ? 'plan_edit' : 'plan_add', 'title' => $title, 'day' => $day]);
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_plan':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_row($db, 'se_plan', $group, $in['id'] ?? 0, 'This plan was already deleted');
        if ((int) $row['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this plan. Close it to see their version.', 409);
        $db->prepare('DELETE FROM se_plan WHERE id = ?')->execute([$row['id']]);
        $db->prepare('UPDATE se_docs SET plan_id = NULL WHERE plan_id = ?')->execute([$row['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'plan_delete', 'title' => $row['title'], 'day' => $row['day']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'create_poll':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $question = clean_text($in['question'] ?? '', 120);
        if ($question === '') fail('Please write the question');
        $options = [];
        foreach ((array) ($in['options'] ?? []) as $o) {
            $o = clean_text($o, 60);
            if ($o !== '' && !in_array(mb_strtolower($o), array_map('mb_strtolower', $options), true)) $options[] = $o;
        }
        if (count($options) < 2 || count($options) > 6) fail('A poll needs 2 to 6 different options');
        $st = $db->prepare('SELECT COUNT(*) FROM se_polls WHERE group_id = ?');
        $st->execute([$gid]);
        if ((int) $st->fetchColumn() >= POLLS_MAX) fail('This group has too many polls. Delete some old ones first.');
        $db->prepare('INSERT INTO se_polls (group_id, question, options, multi, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            ->execute([$gid, $question, json_encode($options, JSON_UNESCAPED_UNICODE), empty($in['multi']) ? 0 : 1, $me, time()]);
        log_activity($db, $gid, $me, ['type' => 'poll_add', 'question' => $question]);
        bump($db, $gid);
        $db->commit();
        push_notify($db, $group, member_ids($db, $gid, true), $me, 'polls', ['body' => member_name($db, $me) . " asked: “{$question}” Tap to vote.", 'url' => "/spliteasy/g/$gid?tab=trip&view=polls"]);
        reply(['ok' => true]);

    case 'vote_poll':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        if ($me === ADMIN_MEMBER) fail("The system admin isn't a member, so can't vote", 403);
        $poll = find_row($db, 'se_polls', $group, $in['id'] ?? 0, 'This poll was deleted');
        if ($poll['closed']) fail('This poll is closed');
        $count = count(json_decode($poll['options'], true) ?: []);
        $choices = array_values(array_unique(array_filter((array) ($in['choices'] ?? []), fn ($c) => is_int($c) && $c >= 0 && $c < $count)));
        if (!$poll['multi'] && count($choices) > 1) fail('Pick just one option');
        $db->prepare('DELETE FROM se_poll_votes WHERE poll_id = ? AND member_id = ?')->execute([$poll['id'], $me]);
        $ins = $db->prepare('INSERT INTO se_poll_votes (poll_id, member_id, choice) VALUES (?, ?, ?)');
        foreach ($choices as $c) $ins->execute([$poll['id'], $me, $c]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'close_poll':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $poll = find_row($db, 'se_polls', $group, $in['id'] ?? 0, 'This poll was deleted');
        check_manager($poll, $group, $me, $uid, 'poll');
        $closed = !empty($in['closed']);
        $db->prepare('UPDATE se_polls SET closed = ? WHERE id = ?')->execute([$closed ? 1 : 0, $poll['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => $closed ? 'poll_close' : 'poll_reopen', 'question' => $poll['question']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_poll':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $poll = find_row($db, 'se_polls', $group, $in['id'] ?? 0, 'This poll was already deleted');
        check_manager($poll, $group, $me, $uid, 'poll');
        $db->prepare('DELETE FROM se_polls WHERE id = ?')->execute([$poll['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'poll_delete', 'question' => $poll['question']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_doc':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $title = clean_text($in['title'] ?? '', 80);
        if ($title === '') fail('Please give it a name');
        $kind = in_array($in['kind'] ?? '', DOC_KINDS, true) ? $in['kind'] : 'other';
        $from = optional_date($in['from'] ?? null);
        $to = $from === null ? null : (optional_date($in['to'] ?? null) ?? $from);
        if ($from !== null && $to < $from) fail('The end date is before the start date');
        if ($from !== null && (strtotime($to) - strtotime($from)) / 86400 > 366) fail('Dates can cover a year at most');
        $time = $from === null ? '' : valid_time($in['time'] ?? '');
        $plan = $in['planId'] ?? null;
        if ($plan !== null) {
            $st = $db->prepare('SELECT id FROM se_plan WHERE id = ? AND group_id = ?');
            $st->execute([is_int($plan) ? $plan : 0, $gid]);
            $plan = $st->fetchColumn() ? (int) $plan : null;
        }
        $private = !empty($in['private']);
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            $row = find_doc($db, $group, $me, $id, 'This document was deleted by someone else');
            check_doc_change($row, $group, $me, $uid);
            if ((int) $row['version'] !== (int) ($in['version'] ?? 0)) fail('Someone else just changed this. Close it to see their version.', 409);
            if ($private !== (bool) $row['private'] && (int) $row['created_by'] !== $me) fail('Only the person who added this can change who sees it', 403);
            $db->prepare('UPDATE se_docs SET title = ?, kind = ?, day_from = ?, day_to = ?, time = ?, plan_id = ?, private = ?, version = version + 1, updated_at = ? WHERE id = ?')
                ->execute([$title, $kind, $from, $to, $time, $plan, (int) $private, time(), $id]);
            $shared = !$private || !$row['private'];
        } else {
            $st = $db->prepare('SELECT COUNT(*) FROM se_docs WHERE group_id = ?');
            $st->execute([$gid]);
            if ((int) $st->fetchColumn() >= DOCS_MAX) fail('This group has ' . DOCS_MAX . ' documents already. Delete some old ones first.');
            [$file, $mime, $size] = store_doc_file($gid, $in['file'] ?? null);
            try {
                $db->prepare('INSERT INTO se_docs (group_id, title, kind, day_from, day_to, time, plan_id, private, file, mime, size, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                    ->execute([$gid, $title, $kind, $from, $to, $time, $plan, (int) $private, $file, $mime, $size, $me, time(), time()]);
            } catch (Throwable $e) {
                se_remove_file($gid, $file);
                throw $e;
            }
            $shared = !$private;
        }
        if ($shared) log_activity($db, $gid, $me, ['type' => $id ? 'doc_edit' : 'doc_add', 'title' => $title]); // private ones leave no trace
        bump($db, $gid);
        $db->commit();
        reply(['ok' => true]);

    case 'delete_doc':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_doc($db, $group, $me, $in['id'] ?? 0, 'This document was already deleted');
        check_doc_change($row, $group, $me, $uid);
        $db->prepare('DELETE FROM se_docs WHERE id = ?')->execute([$row['id']]);
        if (!(int) $row['private']) log_activity($db, (int) $group['id'], $me, ['type' => 'doc_delete', 'title' => $row['title']]);
        bump($db, (int) $group['id']);
        $db->commit();
        se_remove_file((int) $group['id'], $row['file']);
        reply(['ok' => true]);

    case 'toggle_doc':
        require_switch('doc_done');
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $row = find_doc($db, $group, $me, $in['id'] ?? 0, 'This document was deleted by someone else');
        $done = !empty($in['done']); // anyone who can see it can tick it, like the checklist
        $db->prepare('UPDATE se_docs SET done = ?, done_by = ?, updated_at = ? WHERE id = ?')->execute([$done ? 1 : 0, $done ? $me : null, time(), $row['id']]);
        if ((int) $row['private']) bump_quiet($db, (int) $group['id']);
        else bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'doc_file':
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid);
        $row = find_doc($db, $group, $me, $in['id'] ?? 0, 'This document was deleted');
        $data = @file_get_contents(se_group_dir((int) $group['id']) . '/' . $row['file']);
        if ($data === false) fail('This file is missing on the server', 404);
        reply(['id' => (int) $row['id'], 'mime' => $row['mime'], 'data' => base64_encode($data)]);

    case 'push_config':
        $endpoint = (string) ($in['endpoint'] ?? '');
        $here = false;
        if ($endpoint !== '') {
            $st = $db->prepare('SELECT 1 FROM se_push_subs WHERE endpoint_hash = ? AND user_id = ?');
            $st->execute([hash('sha256', $endpoint), $uid]);
            $here = (bool) $st->fetchColumn();
        }
        reply(['key' => push_b64u(push_vapid($db)['public']), 'kinds' => push_kinds($db, $uid), 'thisDevice' => $here, 'off' => !switch_on('push')]);

    case 'push_subscribe':
        $endpoint = (string) ($in['endpoint'] ?? '');
        $p256dh = push_b64u_decode($in['keys']['p256dh'] ?? '');
        $auth = push_b64u_decode($in['keys']['auth'] ?? '');
        if (strlen($endpoint) > 1000 || !push_endpoint_ok($endpoint)) fail("This browser's notification service isn't supported");
        if (strlen($p256dh) !== 65 || $p256dh[0] !== "\x04" || strlen($auth) !== 16 || !push_public_key($p256dh)) fail('Please check the notification keys');
        $tz = (string) ($in['tz'] ?? '');
        if (!in_array($tz, DateTimeZone::listIdentifiers(), true)) $tz = '';
        $db->prepare('INSERT INTO se_push_subs (user_id, endpoint_hash, endpoint, p256dh, auth, tz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE user_id = VALUES(user_id), p256dh = VALUES(p256dh), auth = VALUES(auth), tz = IF(VALUES(tz) = \'\', tz, VALUES(tz))')
            ->execute([$uid, hash('sha256', $endpoint), $endpoint, push_b64u($p256dh), push_b64u($auth), $tz, time()]);
        // A person keeps at most PUSH_SUBS_PER_USER devices; the oldest go first.
        $st = $db->prepare('SELECT id FROM se_push_subs WHERE user_id = ? ORDER BY id DESC LIMIT 100 OFFSET ' . PUSH_SUBS_PER_USER);
        $st->execute([$uid]);
        foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $old) $db->prepare('DELETE FROM se_push_subs WHERE id = ?')->execute([$old]);
        reply(['ok' => true]);

    case 'push_unsubscribe':
        $db->prepare('DELETE FROM se_push_subs WHERE endpoint_hash = ? AND user_id = ?')->execute([hash('sha256', (string) ($in['endpoint'] ?? '')), $uid]);
        reply(['ok' => true]);

    case 'push_prefs':
        $kinds = array_values(array_intersect(PUSH_KINDS, (array) ($in['kinds'] ?? [])));
        $db->prepare('INSERT INTO se_push_prefs (user_id, kinds) VALUES (?, ?) ON DUPLICATE KEY UPDATE kinds = VALUES(kinds)')->execute([$uid, implode(',', $kinds)]);
        reply(['kinds' => $kinds]);

    case 'push_test':
        $st = $db->prepare('SELECT COUNT(*) FROM se_push_subs WHERE user_id = ?');
        $st->execute([$uid]);
        if (!(int) $st->fetchColumn()) fail('Turn on notifications on this device first');
        $ins = $db->prepare('INSERT INTO se_push_queue (sub_id, payload, created_at) SELECT id, ?, ? FROM se_push_subs WHERE user_id = ?');
        $ins->execute([json_encode(['title' => '🔔 SplitEasy', 'body' => "Notifications are working. You'll hear about expenses and payments with you, tags and reminders.", 'url' => '/spliteasy/account', 'tag' => 'test'], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), time(), $uid]);
        $GLOBALS['push_pending'] = true;
        reply(['sent' => $ins->rowCount()]);

    case 'push_selftest':
        // Encrypts a fixed text to keys the caller supplies and signs a token for a made-up audience,
        // so a test script can check our encryption and signatures without a real device.
        $p256dh = push_b64u_decode($in['p256dh'] ?? '');
        $auth = push_b64u_decode($in['auth'] ?? '');
        if (strlen($p256dh) !== 65 || strlen($auth) !== 16) fail('Bad keys');
        $vapid = push_vapid($db);
        reply([
            'body' => push_b64u(push_encrypt('SplitEasy push self-test ✓', $p256dh, $auth)),
            'authorization' => push_vapid_header('https://selftest.invalid/x', $vapid, 60),
        ]);

    case 'mute_group':
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid);
        if ($me === ADMIN_MEMBER) fail("You're not a member of this group");
        $db->prepare('UPDATE se_members SET muted = ? WHERE id = ?')->execute([empty($in['muted']) ? 0 : 1, $me]);
        reply(['ok' => true]);

    case 'remind':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $to = $in['to'] ?? null;
        if (!is_int($to) || $to === $me || !in_array($to, member_ids($db, $gid, true), true)) fail('Please choose who to remind');
        $currency = clean_currency($in['currency'] ?? '');
        if ($currency === '') fail('Unknown currency');
        $amount = valid_amount($in['amount'] ?? null);
        $st = $db->prepare('SELECT at FROM se_push_reminds WHERE group_id = ? AND from_member = ? AND to_member = ?');
        $st->execute([$gid, $me, $to]);
        $last = (int) $st->fetchColumn();
        if ($last > time() - 6 * 3600) fail('You sent ' . member_name($db, $to) . ' a reminder in the last few hours. Give them a little time.', 429);
        $sent = push_notify($db, $group, [$to], $me, 'remind', [
            'body' => member_name($db, $me) . ' sent a friendly reminder: you owe them ' . push_money($amount, $currency) . '. Tap to settle up.',
            'url' => "/spliteasy/g/$gid?tab=balances",
            'tag' => "remind-$gid-$me",
        ]);
        if ($sent) $db->prepare('REPLACE INTO se_push_reminds (group_id, from_member, to_member, at) VALUES (?, ?, ?, ?)')->execute([$gid, $me, $to, time()]);
        $db->commit();
        reply(['sent' => $sent > 0]);

    case 'mentions':
        // Notes that tag the caller and that they haven't looked at yet, newest first.
        $st = $db->prepare('SELECT n.id, n.body, n.group_id, g.name AS group_name, g.emoji, COALESCE(u.name, b.name) AS by_name
            FROM se_members m
            JOIN se_note_mentions x ON x.member_id = m.id AND x.seen_at = 0
            JOIN se_notes n ON n.id = x.note_id
            JOIN se_groups g ON g.id = n.group_id
            LEFT JOIN se_members b ON b.id = x.tagged_by
            LEFT JOIN users u ON u.id = b.user_id
            WHERE m.user_id = ? AND m.removed = 0 ORDER BY x.created_at DESC, n.id DESC LIMIT 20');
        $st->execute([$uid]);
        reply(['mentions' => array_map(fn ($x) => [
            'noteId' => (int) $x['id'],
            'groupId' => (int) $x['group_id'],
            'groupName' => $x['group_name'],
            'emoji' => $x['emoji'],
            'by' => $x['by_name'] ?? 'System admin',
            'text' => mb_substr($x['body'], 0, 100),
        ], $st->fetchAll())]);

    case 'seen_mentions':
        $noteId = (int) ($in['noteId'] ?? 0); // 0 = every note in the group
        $db->prepare('UPDATE se_note_mentions x JOIN se_members m ON m.id = x.member_id SET x.seen_at = ?
            WHERE m.user_id = ? AND m.group_id = ? AND x.seen_at = 0 AND (? = 0 OR x.note_id = ?)')
            ->execute([time(), $uid, (int) ($in['groupId'] ?? 0), $noteId, $noteId]);
        reply(['ok' => true]);

    case 'invite_info':
        $st = $db->prepare('SELECT * FROM se_groups WHERE invite_token = ?');
        $st->execute([(string) ($in['token'] ?? '')]);
        $group = $st->fetch();
        if (!$group) fail('This invite link is no longer valid. Ask for a new one.', 404);
        $st = $db->prepare('SELECT id FROM se_members WHERE group_id = ? AND user_id = ? AND removed = 0');
        $st->execute([$group['id'], $uid]);
        $already = (bool) $st->fetchColumn();
        $st = $db->prepare('SELECT id, name FROM se_members WHERE group_id = ? AND user_id IS NULL AND removed = 0 ORDER BY name');
        $st->execute([$group['id']]);
        $st2 = $db->prepare('SELECT COUNT(*) FROM se_members WHERE group_id = ? AND removed = 0');
        $st2->execute([$group['id']]);
        reply([
            'group' => ['id' => (int) $group['id'], 'name' => $group['name'], 'emoji' => $group['emoji'], 'members' => (int) $st2->fetchColumn()],
            'alreadyMember' => $already,
            'guests' => array_map(fn ($g) => ['id' => (int) $g['id'], 'name' => $g['name']], $st->fetchAll()),
        ]);

    case 'join':
        $db->beginTransaction();
        $st = $db->prepare('SELECT * FROM se_groups WHERE invite_token = ? FOR UPDATE');
        $st->execute([(string) ($in['token'] ?? '')]);
        $group = $st->fetch();
        if (!$group) fail('This invite link is no longer valid. Ask for a new one.', 404);
        $gid = (int) $group['id'];
        $st = $db->prepare('SELECT id, removed FROM se_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $uid]);
        $mine = $st->fetch();
        if ($mine && !(int) $mine['removed']) {
            $db->commit();
            reply(['groupId' => $gid]);
        }
        $claim = (int) ($in['claimMemberId'] ?? 0);
        if ($claim) {
            if ($mine) fail('You were in this group before, so you can\'t take over a guest. Join as yourself.');
            $st = $db->prepare('UPDATE se_members SET user_id = ?, upi = NULL WHERE id = ? AND group_id = ? AND user_id IS NULL AND removed = 0');
            $st->execute([$uid, $claim, $gid]);
            if ($st->rowCount() !== 1) fail('Someone else already claimed that name. Pick again.', 409);
            $me = $claim;
        } elseif ($mine) {
            $db->prepare('UPDATE se_members SET removed = 0 WHERE id = ?')->execute([$mine['id']]);
            $me = (int) $mine['id'];
        } else {
            $db->prepare('INSERT INTO se_members (group_id, user_id, name, created_at) VALUES (?, ?, ?, ?)')->execute([$gid, $uid, $user['name'], time()]);
            $me = (int) $db->lastInsertId();
        }
        log_activity($db, $gid, $me, ['type' => 'member_join', 'name' => $user['name']]);
        bump($db, $gid);
        $db->commit();
        reply(['groupId' => $gid]);

    // ---------- system admin dashboard ----------

    case 'admin_overview':
        require_admin($user);
        $now = time();
        $st = $db->prepare('SELECT COUNT(*) AS total, SUM(created_at >= ?) AS new_week, SUM(last_seen >= ?) AS now_active,
            SUM(last_seen >= ?) AS day_active, SUM(last_seen >= ?) AS week_active FROM users');
        $st->execute([$now - 7 * 86400, $now - 300, $now - 86400, $now - 7 * 86400]);
        $u = $st->fetch();
        $st = $db->prepare('SELECT COUNT(DISTINCT user_id) FROM sessions WHERE expires_at > ?');
        $st->execute([$now]);
        reply([
            'accounts' => (int) $u['total'],
            'newThisWeek' => (int) $u['new_week'],
            'signedIn' => (int) $st->fetchColumn(),
            'activeNow' => (int) $u['now_active'],
            'activeDay' => (int) $u['day_active'],
            'activeWeek' => (int) $u['week_active'],
            'groups' => (int) $db->query('SELECT COUNT(*) FROM se_groups')->fetchColumn(),
            'expenses' => (int) $db->query('SELECT COUNT(*) FROM se_expenses WHERE deleted = 0')->fetchColumn(),
        ]);

    case 'admin_groups':
        require_admin($user);
        $like = like_pattern($in['q'] ?? '');
        $st = $db->prepare('SELECT g.id, g.name, g.emoji, g.created_at, g.updated_at, u.name AS owner,
            (SELECT COUNT(*) FROM se_members m WHERE m.group_id = g.id AND m.removed = 0) AS members,
            (SELECT COUNT(*) FROM se_expenses e WHERE e.group_id = g.id AND e.deleted = 0) AS expenses
            FROM se_groups g LEFT JOIN users u ON u.id = g.owner_id
            WHERE g.name LIKE ? OR u.name LIKE ? OR u.email LIKE ? ORDER BY g.updated_at DESC, g.id DESC LIMIT ' . ADMIN_LIST_LIMIT);
        $st->execute([$like, $like, $like]);
        $groups = [];
        foreach ($st->fetchAll() as $g) {
            $groups[(int) $g['id']] = [
                'id' => (int) $g['id'],
                'name' => $g['name'],
                'emoji' => $g['emoji'],
                'owner' => $g['owner'] ?? '',
                'members' => (int) $g['members'],
                'expenses' => (int) $g['expenses'],
                'updatedAt' => (int) $g['updated_at'],
                'totals' => [],
            ];
        }
        if ($groups) {
            $ids = implode(',', array_keys($groups)); // integers from our own table
            foreach ($db->query("SELECT group_id, currency, SUM(amount) AS total FROM se_expenses WHERE deleted = 0 AND group_id IN ($ids) GROUP BY group_id, currency ORDER BY currency") as $t) {
                $groups[(int) $t['group_id']]['totals'][] = ['currency' => $t['currency'], 'amount' => (int) $t['total']];
            }
        }
        reply(['groups' => array_values($groups), 'limit' => ADMIN_LIST_LIMIT]);

    case 'admin_switches':
        require_admin($user);
        reply(['off' => switched_off(true)]);

    case 'admin_set_switch':
        require_admin($user);
        $name = (string) ($in['name'] ?? '');
        if (!in_array($name, SWITCHES, true)) fail('Unknown feature');
        if (!empty($in['on'])) $db->prepare('DELETE FROM se_switches_off WHERE name = ?')->execute([$name]);
        else $db->prepare('INSERT IGNORE INTO se_switches_off (name, at) VALUES (?, ?)')->execute([$name, time()]);
        reply(['off' => switched_off(true)]);

    case 'admin_users':
        require_admin($user);
        $like = like_pattern($in['q'] ?? '');
        $st = $db->prepare('SELECT u.id, u.name, u.email, u.created_at, u.last_seen, u.google_sub IS NOT NULL AS google,
            (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS devices,
            (SELECT COUNT(*) FROM se_members m WHERE m.user_id = u.id AND m.removed = 0) AS member_of
            FROM users u WHERE u.name LIKE ? OR u.email LIKE ? ORDER BY u.last_seen DESC, u.id DESC LIMIT ' . ADMIN_LIST_LIMIT);
        $st->execute([time(), $like, $like]);
        reply(['users' => array_map(fn ($u) => [
            'id' => (int) $u['id'],
            'name' => $u['name'],
            'email' => $u['email'],
            'createdAt' => (int) $u['created_at'],
            'lastSeen' => (int) $u['last_seen'],
            'google' => (bool) $u['google'],
            'devices' => (int) $u['devices'],
            'groups' => (int) $u['member_of'],
        ], $st->fetchAll()), 'limit' => ADMIN_LIST_LIMIT]);

    case 'admin_ideas':
        require_admin($user);
        reply(['ideas' => array_map('idea_view', $db->query('SELECT * FROM admin_ideas ORDER BY id DESC LIMIT 500')->fetchAll())]);

    case 'admin_save_idea':
        require_admin($user);
        $body = trim(str_replace(["\r\n", "\r"], "\n", (string) ($in['body'] ?? '')));
        if ($body === '') fail('Please write your idea');
        if (mb_strlen($body) > NOTE_MAX) fail('Ideas can be at most ' . NOTE_MAX . ' characters');
        $app = in_array($in['app'] ?? '', IDEA_APPS, true) ? $in['app'] : 'spliteasy';
        $priority = max(0, min(2, (int) ($in['priority'] ?? 1)));
        $status = in_array($in['status'] ?? '', IDEA_STATUSES, true) ? $in['status'] : 'new';
        $id = (int) ($in['id'] ?? 0);
        if ($id) {
            $db->prepare('UPDATE admin_ideas SET body = ?, app = ?, priority = ?, status = ?, updated_at = ? WHERE id = ?')
                ->execute([$body, $app, $priority, $status, time(), $id]);
        } else {
            $db->prepare('INSERT INTO admin_ideas (body, app, priority, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
                ->execute([$body, $app, $priority, $status, time(), time()]);
        }
        reply(['ok' => true]);

    case 'admin_delete_idea':
        require_admin($user);
        $db->prepare('DELETE FROM admin_ideas WHERE id = ?')->execute([(int) ($in['id'] ?? 0)]);
        reply(['ok' => true]);

    default:
        fail('Unknown action');
}
