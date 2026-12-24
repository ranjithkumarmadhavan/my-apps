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
];

$in = input();
$db = db();
migrate($db, 'spliteasy', SPLITEASY_SCHEMA);
$user = require_user($db);
$uid = (int) $user['id'];
$action = (string) ($in['action'] ?? '');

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

    $st = $db->prepare('SELECT m.id, m.user_id, m.removed, COALESCE(u.name, m.name) AS name, COALESCE(u.upi, m.upi) AS upi
        FROM se_members m LEFT JOIN users u ON u.id = m.user_id WHERE m.group_id = ? ORDER BY m.id');
    $st->execute([$gid]);
    $members = array_map(fn ($m) => [
        'id' => (int) $m['id'],
        'name' => $m['name'],
        'upi' => $m['upi'] ?? '',
        'linked' => $m['user_id'] !== null,
        'removed' => (bool) $m['removed'],
        'isMe' => (int) $m['id'] === $meId,
    ], $st->fetchAll());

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
            'splitType' => $e['split_type'],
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
        ],
        'meId' => $meId,
        'members' => $members,
        'expenses' => array_values($expenses),
        'payments' => $payments,
        'notes' => $notes,
        'contacts' => $contacts,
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
function save_mentions(PDO $db, int $groupId, int $noteId, $ids, int $me): void
{
    $ids = array_values(array_unique(array_filter((array) $ids, 'is_int')));
    $st = $db->prepare('SELECT member_id FROM se_note_mentions WHERE note_id = ?');
    $st->execute([$noteId]);
    $old = array_map('intval', $st->fetchAll(PDO::FETCH_COLUMN));
    $del = $db->prepare('DELETE FROM se_note_mentions WHERE note_id = ? AND member_id = ?');
    foreach (array_diff($old, $ids) as $m) $del->execute([$noteId, $m]);
    $ins = $db->prepare('INSERT INTO se_note_mentions (note_id, member_id, tagged_by, created_at, seen_at) VALUES (?, ?, ?, ?, ?)');
    foreach (array_diff(array_intersect($ids, member_ids($db, $groupId, true)), $old) as $m) {
        $ins->execute([$noteId, $m, $me, time(), $m === $me ? time() : 0]);
    }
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

switch ($action) {
    case 'groups':
        $st = $db->prepare('SELECT g.id, g.name, g.emoji, g.currency, g.updated_at, m.id AS me,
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
            'net' => (object) member_net($db, (int) $g['id'], (int) $g['me']),
        ], $st->fetchAll());
        reply(['groups' => $groups]);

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
            reply(['unchanged' => true]);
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
        $category = in_array($in['category'] ?? '', CATEGORIES, true) ? $in['category'] : '';
        $type = (string) ($in['splitType'] ?? '');
        if ($desc === '') fail('Please add a description');
        if ($currency === '') fail('Unknown currency');

        $id = (int) ($in['id'] ?? 0);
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
        $split = check_people((array) ($in['split'] ?? []), 'w', $allowed, 'this is split with');
        $seq = $existing ? (int) $existing['seq'] : (int) $group['seq'];
        $shares = allocate($amount, $type, $split, $seq);

        $now = time();
        if ($existing) {
            $db->prepare('UPDATE se_expenses SET description = ?, currency = ?, amount = ?, spent_on = ?, category = ?, split_type = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
                ->execute([$desc, $currency, $amount, $date, $category, $type, $me, $now, $id]);
            $db->prepare('DELETE FROM se_expense_payers WHERE expense_id = ?')->execute([$id]);
            $db->prepare('DELETE FROM se_expense_shares WHERE expense_id = ?')->execute([$id]);
        } else {
            $db->prepare('INSERT INTO se_expenses (group_id, description, currency, amount, spent_on, category, split_type, seq, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
                ->execute([$gid, $desc, $currency, $amount, $date, $category, $type, $seq, $me, $me, $now, $now]);
            $id = (int) $db->lastInsertId();
            $db->prepare('UPDATE se_groups SET seq = seq + 1 WHERE id = ?')->execute([$gid]);
        }
        $ins = $db->prepare('INSERT INTO se_expense_payers (expense_id, member_id, amount) VALUES (?, ?, ?)');
        foreach ($payers as $p) $ins->execute([$id, $p['m'], $p['a']]);
        $ins = $db->prepare('INSERT INTO se_expense_shares (expense_id, member_id, amount, weight) VALUES (?, ?, ?, ?)');
        foreach ($shares as $s) $ins->execute([$id, $s['m'], $s['a'], $s['w']]);
        log_activity($db, $gid, $me, ['type' => $existing ? 'expense_edit' : 'expense_add', 'desc' => $desc, 'currency' => $currency, 'amount' => $amount]);
        bump($db, $gid);
        $db->commit();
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
        log_activity($db, (int) $group['id'], $me, ['type' => 'expense_delete', 'desc' => $e['description'], 'currency' => $e['currency'], 'amount' => (int) $e['amount']]);
        bump($db, (int) $group['id']);
        $db->commit();
        reply(['ok' => true]);

    case 'save_payment':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $gid = (int) $group['id'];
        $active = member_ids($db, $gid, true);
        $from = $in['from'] ?? null;
        $to = $in['to'] ?? null;
        if (!is_int($from) || !is_int($to) || !in_array($from, $active, true) || !in_array($to, $active, true) || $from === $to) {
            fail('Please choose who paid whom');
        }
        $currency = clean_currency($in['currency'] ?? '');
        if ($currency === '') fail('Unknown currency');
        $amount = valid_amount($in['amount'] ?? null);
        $date = valid_date($in['date'] ?? '');
        $note = clean_text($in['note'] ?? '', 80);
        $db->prepare('INSERT INTO se_payments (group_id, from_member, to_member, currency, amount, paid_on, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            ->execute([$gid, $from, $to, $currency, $amount, $date, $note, $me, time()]);
        $pid = (int) $db->lastInsertId();
        log_activity($db, $gid, $me, ['type' => 'payment_add', 'from' => $from, 'to' => $to, 'currency' => $currency, 'amount' => $amount]);
        bump($db, $gid);
        $db->commit();
        reply(['paymentId' => $pid]);

    case 'delete_payment':
        $db->beginTransaction();
        [$group, $me] = membership($db, (int) ($in['groupId'] ?? 0), $uid, true);
        $st = $db->prepare('SELECT * FROM se_payments WHERE id = ? AND group_id = ? AND deleted = 0');
        $st->execute([(int) ($in['id'] ?? 0), $group['id']]);
        $p = $st->fetch();
        if (!$p) fail('This payment was already deleted', 409);
        $db->prepare('UPDATE se_payments SET deleted = 1 WHERE id = ?')->execute([$p['id']]);
        log_activity($db, (int) $group['id'], $me, ['type' => 'payment_delete', 'from' => (int) $p['from_member'], 'to' => (int) $p['to_member'], 'currency' => $p['currency'], 'amount' => (int) $p['amount']]);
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
        save_mentions($db, $gid, $noteId, $in['mentions'] ?? [], $me);
        log_activity($db, $gid, $me, ['type' => $id ? 'note_edit' : 'note_add']);
        bump($db, $gid);
        $db->commit();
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
