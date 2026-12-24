<?php
/**
 * Where uploaded trip documents (tickets, bookings) are kept: a folder in the hosting account's home,
 * outside every website, so a file can never be fetched by URL. They are only ever read through
 * index.php (action doc_file), after checking the person is in the group.
 *
 * Required by index.php and on-account-delete.php; never run directly (blocked in .htaccess).
 */
declare(strict_types=1);

function se_files_dir(): string
{
    $dir = (string) (config()['files_dir'] ?? '');
    if ($dir === '') {
        $home = function_exists('posix_getpwuid') ? (string) (posix_getpwuid(posix_geteuid())['dir'] ?? '') : '';
        // home/domains/<site>/public_html/apps/spliteasy/api → home
        $dir = ($home !== '' ? $home : dirname(__DIR__, 6)) . '/spliteasy-files';
    }
    return $dir;
}

function se_group_dir(int $groupId): string
{
    return se_files_dir() . '/g' . $groupId;
}

function se_remove_file(int $groupId, string $name): void
{
    if (preg_match('/^[a-f0-9]{32}\.(jpg|pdf)$/', $name)) @unlink(se_group_dir($groupId) . '/' . $name);
}

function se_remove_group_files(int $groupId): void
{
    $dir = se_group_dir($groupId);
    foreach (glob($dir . '/*') ?: [] as $f) @unlink($f);
    @rmdir($dir);
}
