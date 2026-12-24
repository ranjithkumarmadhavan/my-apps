<?php
/**
 * Run by a Hostinger cron job every 5 minutes (command line only; blocked on the web by .htaccess):
 * sends notifications still waiting (retries, or anything the request that queued them didn't finish)
 * and the 8 AM "tickets needed today" alerts.
 */
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}
require __DIR__ . '/../../api/lib/bootstrap.php';
require_once __DIR__ . '/push.php';

$db = db();
if (!$db->query("SHOW TABLES LIKE 'se_push_queue'")->fetchColumn()) exit; // SplitEasy hasn't set up notifications yet
if ($db->query("SHOW TABLES LIKE 'se_switches_off'")->fetchColumn() && $db->query("SELECT 1 FROM se_switches_off WHERE name = 'push'")->fetchColumn()) {
    $db->exec('DELETE FROM se_push_queue'); // the admin switched notifications off for everyone
    exit;
}
push_morning($db);
for ($i = 0; $i < 10; $i++) {
    $left = (int) $db->query('SELECT COUNT(*) FROM se_push_queue WHERE claim IS NULL AND next_at <= ' . time())->fetchColumn();
    if (!$left) break;
    push_flush($db, 100);
}
echo "ok\n";
