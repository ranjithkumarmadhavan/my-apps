<?php
/**
 * Phone notifications (Web Push) without any outside service: messages are encrypted for each device
 * (RFC 8291, aes128gcm) and signed with our own VAPID key (RFC 8292), both with PHP's OpenSSL, then
 * posted to the browser's push service (Google, Mozilla, Apple, Microsoft), which can't read them.
 *
 * Changes queue a message per device (push_notify); the queue is sent after the reply has gone out
 * (push_flush from a shutdown function), and cron.php sends anything left plus the 8 AM ticket alerts.
 * dev/mockApi.js mirrors the rules (its "sending" only records the messages).
 *
 * Required by index.php and cron.php; never run directly (blocked in .htaccess).
 */
declare(strict_types=1);

const PUSH_KINDS = ['money', 'tags', 'remind', 'tickets', 'polls', 'items'];
const PUSH_DEFAULT_KINDS = ['money', 'tags', 'remind', 'tickets'];
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'notify.windows.com'];
const PUSH_SUBS_PER_USER = 10;
const PUSH_TRIES = 4;
const PUSH_MAX_AGE = 86400; // undelivered messages older than a day are dropped
const PUSH_CONTACT = 'mailto:noreply@ranjithkumarmadhavan.com';

function push_b64u(string $s): string
{
    return rtrim(strtr(base64_encode($s), '+/', '-_'), '=');
}

function push_b64u_decode($s): string
{
    $s = strtr((string) $s, '-_', '+/');
    $out = base64_decode($s . str_repeat('=', (4 - strlen($s) % 4) % 4), true);
    return $out === false ? '' : $out;
}

function push_pad32(string $s): string
{
    return str_pad(substr($s, -32), 32, "\0", STR_PAD_LEFT);
}

/** Raw uncompressed P-256 public point (65 bytes) of an OpenSSL key. */
function push_raw_public($key): string
{
    $d = openssl_pkey_get_details($key);
    return "\x04" . push_pad32($d['ec']['x']) . push_pad32($d['ec']['y']);
}

/** A raw P-256 public point as an OpenSSL public key. */
function push_public_key(string $raw)
{
    $der = hex2bin('3059301306072a8648ce3d020106082a8648ce3d030107034200') . $raw;
    return openssl_pkey_get_public("-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n");
}

function push_new_key()
{
    return openssl_pkey_new(['curve_name' => 'prime256v1', 'private_key_type' => OPENSSL_KEYTYPE_EC]);
}

/** Our VAPID key pair ['pem', 'public' (raw 65 bytes)], made on first use and kept in the database. */
function push_vapid(PDO $db): array
{
    static $vapid = null;
    if ($vapid) return $vapid;
    $row = $db->query('SELECT private_pem, public_key FROM se_push_keys WHERE id = 1')->fetch();
    if (!$row) {
        $key = push_new_key();
        openssl_pkey_export($key, $pem);
        $db->prepare('INSERT IGNORE INTO se_push_keys (id, private_pem, public_key) VALUES (1, ?, ?)')->execute([$pem, push_b64u(push_raw_public($key))]);
        $row = $db->query('SELECT private_pem, public_key FROM se_push_keys WHERE id = 1')->fetch();
    }
    return $vapid = ['pem' => $row['private_pem'], 'public' => push_b64u_decode($row['public_key'])];
}

/** RFC 8291 message encryption for one device (aes128gcm, a single record). */
function push_encrypt(string $plain, string $uaPublic, string $authSecret, ?string $salt = null, $asKey = null): string
{
    $as = $asKey ?? push_new_key();
    $asPublic = push_raw_public($as);
    $secret = openssl_pkey_derive(push_public_key($uaPublic), $as);
    if ($secret === false || strlen($secret) !== 32) throw new RuntimeException('ECDH failed');
    $salt ??= random_bytes(16);
    $ikm = hash_hkdf('sha256', $secret, 32, "WebPush: info\0" . $uaPublic . $asPublic, $authSecret);
    $cek = hash_hkdf('sha256', $ikm, 16, "Content-Encoding: aes128gcm\0", $salt);
    $nonce = hash_hkdf('sha256', $ikm, 12, "Content-Encoding: nonce\0", $salt);
    $tag = '';
    $cipher = openssl_encrypt($plain . "\x02", 'aes-128-gcm', $cek, OPENSSL_RAW_DATA, $nonce, $tag, '', 16);
    return $salt . pack('N', 4096) . chr(65) . $asPublic . $cipher . $tag;
}

/** An ES256 signature as JOSE wants it (r || s, 64 bytes) from OpenSSL's DER. */
function push_der_to_jose(string $der): string
{
    $pos = 2 + ((ord($der[1]) & 0x80) ? (ord($der[1]) & 0x7f) : 0);
    $out = '';
    for ($i = 0; $i < 2; $i++) {
        $len = ord($der[$pos + 1]);
        $out .= push_pad32(ltrim(substr($der, $pos + 2, $len), "\0"));
        $pos += 2 + $len;
    }
    return $out;
}

/** RFC 8292 "Authorization: vapid t=…, k=…" for one push service. */
function push_vapid_header(string $endpoint, array $vapid, int $ttl = 43200): string
{
    $u = parse_url($endpoint);
    $head = push_b64u('{"typ":"JWT","alg":"ES256"}');
    $claims = push_b64u(json_encode(['aud' => $u['scheme'] . '://' . $u['host'], 'exp' => time() + $ttl, 'sub' => PUSH_CONTACT]));
    openssl_sign("$head.$claims", $der, $vapid['pem'], OPENSSL_ALGO_SHA256);
    return 'vapid t=' . "$head.$claims." . push_b64u(push_der_to_jose($der)) . ', k=' . push_b64u($vapid['public']);
}

/** Only real push services, so a made-up "endpoint" can't make our server call anywhere else. */
function push_endpoint_ok(string $url): bool
{
    $u = parse_url($url);
    if (($u['scheme'] ?? '') !== 'https' || empty($u['host']) || isset($u['user']) || isset($u['port'])) return false;
    foreach (PUSH_HOSTS as $h) {
        if ($u['host'] === $h || str_ends_with($u['host'], '.' . $h)) return true;
    }
    return str_ends_with($u['host'], '.push.apple.com');
}

/** The notification kinds a person wants. */
function push_kinds(PDO $db, int $userId): array
{
    $st = $db->prepare('SELECT kinds FROM se_push_prefs WHERE user_id = ?');
    $st->execute([$userId]);
    $kinds = $st->fetchColumn();
    return $kinds === false ? PUSH_DEFAULT_KINDS : array_values(array_intersect(PUSH_KINDS, explode(',', (string) $kinds)));
}

/** Queues a message for every device of each user (when they want this kind). Returns how many devices. */
function push_queue(PDO $db, array $userIds, string $kind, array $message): int
{
    if (function_exists('switch_on') && !switch_on('push')) return 0; // switched off for everyone
    $count = 0;
    $subs = $db->prepare('SELECT id FROM se_push_subs WHERE user_id = ?');
    $ins = $db->prepare('INSERT INTO se_push_queue (sub_id, payload, created_at) VALUES (?, ?, ?)');
    foreach (array_unique($userIds) as $u) {
        if (!in_array($kind, push_kinds($db, (int) $u), true)) continue;
        $subs->execute([$u]);
        foreach ($subs->fetchAll(PDO::FETCH_COLUMN) as $sub) {
            $ins->execute([$sub, json_encode($message, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), time()]);
            $count++;
        }
    }
    if ($count) $GLOBALS['push_pending'] = true;
    return $count;
}

/**
 * Notifies group members (by member id): only those with an account, still in the group, who haven't muted
 * it, and never whoever made the change. $message is the payload, or a function (memberId) => payload|null.
 */
function push_notify(PDO $db, array $group, array $memberIds, int $actor, string $kind, $message): int
{
    $memberIds = array_values(array_unique(array_filter($memberIds, fn ($m) => $m !== $actor)));
    if (!$memberIds) return 0;
    $st = $db->prepare('SELECT id, user_id FROM se_members WHERE group_id = ? AND removed = 0 AND muted = 0 AND user_id IS NOT NULL AND id IN (' . implode(',', array_fill(0, count($memberIds), '?')) . ')');
    $st->execute(array_merge([$group['id']], $memberIds));
    $actorUser = $GLOBALS['uid'] ?? 0;
    $count = 0;
    foreach ($st->fetchAll() as $m) {
        if ((int) $m['user_id'] === $actorUser) continue;
        $msg = is_callable($message) ? $message((int) $m['id']) : $message;
        if (!$msg) continue;
        $msg += ['tag' => 'g' . $group['id'], 'title' => trim($group['emoji'] . ' ' . $group['name'])];
        $count += push_queue($db, [(int) $m['user_id']], $kind, $msg);
    }
    return $count;
}

/** Sends queued messages (a batch at a time, several in parallel). Safe to run from two places at once. */
function push_flush(PDO $db, int $limit = 50): void
{
    $claim = bin2hex(random_bytes(8));
    $now = time();
    $db->prepare('DELETE FROM se_push_queue WHERE created_at < ? OR tries >= ?')->execute([$now - PUSH_MAX_AGE, PUSH_TRIES]);
    $db->prepare('UPDATE se_push_queue SET claim = ?, claimed_at = ? WHERE (claim IS NULL OR claimed_at < ?) AND next_at <= ? ORDER BY id LIMIT ' . (int) $limit)
        ->execute([$claim, $now, $now - 120, $now]);
    $st = $db->prepare('SELECT q.id, q.payload, q.tries, s.id AS sub, s.endpoint, s.p256dh, s.auth FROM se_push_queue q JOIN se_push_subs s ON s.id = q.sub_id WHERE q.claim = ?');
    $st->execute([$claim]);
    $rows = $st->fetchAll();
    if (!$rows) return;
    $vapid = push_vapid($db);
    $multi = curl_multi_init();
    $handles = [];
    foreach ($rows as $r) {
        try {
            $body = push_encrypt($r['payload'], push_b64u_decode($r['p256dh']), push_b64u_decode($r['auth']));
        } catch (Throwable $e) {
            $db->prepare('DELETE FROM se_push_subs WHERE id = ?')->execute([$r['sub']]); // unusable keys
            continue;
        }
        $h = curl_init($r['endpoint']);
        curl_setopt_array($h, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => $body,
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_CONNECTTIMEOUT => 5,
            CURLOPT_TIMEOUT => 10,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER => [
                'Authorization: ' . push_vapid_header($r['endpoint'], $vapid),
                'Content-Type: application/octet-stream',
                'Content-Encoding: aes128gcm',
                'TTL: 86400',
                'Urgency: normal',
            ],
        ]);
        curl_multi_add_handle($multi, $h);
        $handles[] = [$h, $r];
    }
    do {
        $status = curl_multi_exec($multi, $running);
        if ($running) curl_multi_select($multi, 1.0);
    } while ($running && $status === CURLM_OK);
    $done = $db->prepare('DELETE FROM se_push_queue WHERE id = ?');
    $gone = $db->prepare('DELETE FROM se_push_subs WHERE id = ?'); // cascades to its queued messages
    $ok = $db->prepare('UPDATE se_push_subs SET last_ok = ? WHERE id = ?');
    $retry = $db->prepare('UPDATE se_push_queue SET tries = tries + 1, claim = NULL, next_at = ? WHERE id = ?');
    foreach ($handles as [$h, $r]) {
        $code = (int) curl_getinfo($h, CURLINFO_RESPONSE_CODE);
        if ($code >= 200 && $code < 300) {
            $done->execute([$r['id']]);
            $ok->execute([time(), $r['sub']]);
        } elseif (in_array($code, [400, 403, 404, 410], true)) {
            $gone->execute([$r['sub']]); // the browser dropped this subscription (or it was never valid)
        } elseif ($code === 413) {
            $done->execute([$r['id']]);
        } else {
            $retry->execute([time() + 60 * (2 ** (int) $r['tries']), $r['id']]);
        }
        curl_multi_remove_handle($multi, $h);
        curl_close($h);
    }
    curl_multi_close($multi);
}

/** Sends what this request queued, after the reply has reached the phone. */
function push_after_reply(PDO $db): void
{
    if (empty($GLOBALS['push_pending'])) return;
    ignore_user_abort(true);
    if (function_exists('litespeed_finish_request')) litespeed_finish_request();
    elseif (function_exists('fastcgi_finish_request')) fastcgi_finish_request();
    try {
        push_flush($db);
    } catch (Throwable $e) {
        // cron.php tries again
    }
}

/** 8 AM (in each person's own time zone) "tickets needed today" alerts. Run by cron.php. */
function push_morning(PDO $db): void
{
    $users = $db->query('SELECT s.user_id, s.tz FROM se_push_subs s JOIN (SELECT user_id, MAX(id) AS last FROM se_push_subs GROUP BY user_id) x ON x.last = s.id')->fetchAll();
    $sent = $db->prepare('SELECT morning_sent FROM se_push_prefs WHERE user_id = ?');
    $mark = $db->prepare('INSERT INTO se_push_prefs (user_id, kinds, morning_sent) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE morning_sent = VALUES(morning_sent)');
    $groups = $db->prepare("SELECT m.id AS member, g.id, g.name, g.emoji FROM se_members m JOIN se_groups g ON g.id = m.group_id
        WHERE m.user_id = ? AND m.removed = 0 AND m.muted = 0 AND g.closed_at = 0 AND FIND_IN_SET('docs', g.features)");
    $docs = $db->prepare("SELECT title, time, day_from FROM se_docs WHERE group_id = ? AND day_from <= ? AND day_to >= ? AND (private = 0 OR created_by = ?)
        AND (done = 0 OR EXISTS (SELECT 1 FROM se_switches_off WHERE name = 'doc_done'))
        ORDER BY time = '', time, id LIMIT 6");
    foreach ($users as $u) {
        $uid = (int) $u['user_id'];
        $kinds = push_kinds($db, $uid);
        if (!array_intersect(['tickets', 'money'], $kinds)) continue;
        try {
            $now = new DateTime('now', new DateTimeZone($u['tz'] ?: 'Asia/Kolkata'));
        } catch (Throwable $e) {
            $now = new DateTime('now', new DateTimeZone('Asia/Kolkata'));
        }
        $hour = (int) $now->format('G');
        $day = $now->format('Y-m-d');
        if ($hour < 8 || $hour >= 12) continue;
        $sent->execute([$uid]);
        if ($sent->fetchColumn() === $day) continue;
        $mark->execute([$uid, implode(',', $kinds), $day]);
        if (in_array('money', $kinds, true)) push_later_due($db, $uid, $day);
        if (!in_array('tickets', $kinds, true)) continue;
        $groups->execute([$uid]);
        foreach ($groups->fetchAll() as $g) {
            $docs->execute([$g['id'], $day, $day, $g['member']]);
            $list = $docs->fetchAll();
            if (!$list) continue;
            $lines = array_map(fn ($d) => $d['title'] . ($d['time'] !== '' && $d['day_from'] === $day ? " ({$d['time']})" : ''), $list);
            push_queue($db, [$uid], 'tickets', [
                'title' => '🎫 Needed today · ' . trim($g['emoji'] . ' ' . $g['name']),
                'body' => implode(', ', $lines),
                'url' => "/spliteasy/g/{$g['id']}?tab=trip&view=docs",
                'tag' => "docs-{$g['id']}-$day",
            ]);
        }
    }
}

/** "Due today" for what's left on pay-later items this person shares in. */
function push_later_due(PDO $db, int $uid, string $day): void
{
    try {
        $st = $db->prepare("SELECT l.id, l.title, l.currency, l.total, g.id AS gid, g.name, g.emoji,
                (SELECT COALESCE(SUM(e.amount), 0) FROM se_expenses e WHERE e.later_id = l.id AND e.deleted = 0) AS paid
            FROM se_later l JOIN se_groups g ON g.id = l.group_id JOIN se_members m ON m.group_id = g.id
            WHERE m.user_id = ? AND m.removed = 0 AND m.muted = 0 AND g.closed_at = 0 AND l.due = ?
                AND NOT EXISTS (SELECT 1 FROM se_switches_off WHERE name = 'later')
                AND EXISTS (SELECT 1 FROM se_expense_shares s JOIN se_expenses x ON x.id = s.expense_id
                    WHERE x.later_id = l.id AND x.deleted = 0 AND s.member_id = m.id AND s.amount > 0)
            ORDER BY l.id LIMIT 20");
        $st->execute([$uid, $day]);
        $rows = $st->fetchAll();
    } catch (Throwable $e) {
        return; // tables not made yet (cron before the first request)
    }
    foreach ($rows as $l) {
        $left = (int) $l['total'] - (int) $l['paid'];
        if ($left <= 0) continue;
        push_queue($db, [$uid], 'money', [
            'title' => '⏳ Due today · ' . trim($l['emoji'] . ' ' . $l['name']),
            'body' => "{$l['title']}: " . push_money($left, $l['currency']) . ' left to pay',
            'url' => "/spliteasy/g/{$l['gid']}",
            'tag' => "later-{$l['id']}-$day",
        ]);
    }
}

/** Money as people read it, e.g. ₹1,250.50 (same digits as the app). */
function push_money(int $amount, string $currency): string
{
    static $fmt = [];
    if (!isset($fmt[$currency])) {
        $f = new NumberFormatter($currency === 'INR' ? 'en_IN' : 'en', NumberFormatter::CURRENCY);
        $f->setTextAttribute(NumberFormatter::CURRENCY_CODE, $currency);
        $fmt[$currency] = $f;
    }
    $f = $fmt[$currency];
    $digits = (int) $f->getAttribute(NumberFormatter::FRACTION_DIGITS);
    return $f->formatCurrency($amount / (10 ** $digits), $currency);
}
