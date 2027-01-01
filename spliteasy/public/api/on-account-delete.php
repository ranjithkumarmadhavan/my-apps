<?php
/**
 * Called by /api/auth.php (action delete_account) inside its transaction, before the user row
 * is deleted. dev/mockApi.js mirrors this in `spliteasyDeleteUser` — keep the two in sync.
 *
 * - Groups the user created pass to the earliest-joined other member who has an account;
 *   if nobody else has one, the group is deleted.
 * - Everywhere else the user becomes a name-only guest (UPI ID removed), so the other
 *   members' expenses and balances stay intact.
 * - Documents they marked "Only me" are deleted, files included; shared ones stay with the group.
 * - Their private expenses, private notes on expenses and personal budgets are deleted.
 */
declare(strict_types=1);

require_once __DIR__ . '/files.php';

return function (PDO $db, array $user): void {
    if (!$db->query("SHOW TABLES LIKE 'se_members'")->fetchColumn()) {
        return; // SplitEasy never used on this install
    }
    $uid = (int) $user['id'];
    $now = time();

    $hasDocs = (bool) $db->query("SHOW TABLES LIKE 'se_docs'")->fetchColumn();
    if ($hasDocs) {
        $st = $db->prepare('SELECT d.id, d.group_id, d.file FROM se_docs d JOIN se_members m ON m.id = d.created_by AND m.group_id = d.group_id
            WHERE m.user_id = ? AND d.private = 1');
        $st->execute([$uid]);
        foreach ($st->fetchAll() as $d) {
            $db->prepare('DELETE FROM se_docs WHERE id = ?')->execute([$d['id']]);
            se_remove_file((int) $d['group_id'], $d['file']);
        }
    }

    if ($db->query("SHOW TABLES LIKE 'se_private'")->fetchColumn()) {
        $db->prepare('DELETE p FROM se_private p JOIN se_members m ON m.id = p.member_id WHERE m.user_id = ?')->execute([$uid]);
    }
    if ($db->query("SHOW TABLES LIKE 'se_expense_notes'")->fetchColumn()) {
        $db->prepare('DELETE n FROM se_expense_notes n JOIN se_members m ON m.id = n.member_id WHERE m.user_id = ?')->execute([$uid]);
    }
    if ($db->query("SHOW COLUMNS FROM se_members LIKE 'my_budget'")->fetchColumn()) {
        $db->prepare('UPDATE se_members SET my_budget = 0 WHERE user_id = ?')->execute([$uid]);
    }

    $st = $db->prepare('SELECT id FROM se_groups WHERE owner_id = ? FOR UPDATE');
    $st->execute([$uid]);
    $heir = $db->prepare('SELECT user_id FROM se_members WHERE group_id = ? AND user_id IS NOT NULL AND user_id <> ? AND removed = 0 ORDER BY id LIMIT 1');
    foreach ($st->fetchAll(PDO::FETCH_COLUMN) as $gid) {
        $heir->execute([$gid, $uid]);
        $next = $heir->fetchColumn();
        if ($next) {
            $db->prepare('UPDATE se_groups SET owner_id = ? WHERE id = ?')->execute([$next, $gid]);
        } else {
            $db->prepare('DELETE FROM se_groups WHERE id = ?')->execute([$gid]); // everything else cascades
            se_remove_group_files((int) $gid);
        }
    }

    $st = $db->prepare('SELECT id, group_id FROM se_members WHERE user_id = ?');
    $st->execute([$uid]);
    $memberships = $st->fetchAll();
    $db->prepare('UPDATE se_members SET user_id = NULL, name = ?, upi = NULL WHERE user_id = ?')->execute([$user['name'], $uid]);
    $log = $db->prepare('INSERT INTO se_activity (group_id, member_id, data, at) VALUES (?, ?, ?, ?)');
    $bump = $db->prepare('UPDATE se_groups SET version = version + 1, updated_at = ? WHERE id = ?');
    foreach ($memberships as $m) {
        $log->execute([$m['group_id'], $m['id'], json_encode(['type' => 'account_deleted', 'name' => $user['name']], JSON_UNESCAPED_UNICODE), $now]);
        $bump->execute([$now, $m['group_id']]);
    }
};
