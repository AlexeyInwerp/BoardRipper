<?php
// BoardRipper — translation corrections sent from inside the app.
//
// Public on purpose: anyone running BoardRipper in another language can send
// "this text should read …". No account, no key. What keeps it usable:
// the key must exist in the published catalog, placeholders must match the
// English, the text is cleaned (no markup, no control characters, no links),
// a per-IP-hash rate limit, and duplicates are dropped. Everything lands in
// private/contrib-<lang>.jsonl; the maintainer reviews it.
//
//   POST contribute.php                         body {lang, key, text, shown, by?, client, version?, build?}
//   GET  contribute.php?op=stats                → {ok, total, perLang: {de: n, …}, contributors}
//   GET  contribute.php?op=list&lang=de&key=K   → {ok, items: [doc + status]}   K = that language's review key or the maintainer key
//   POST contribute.php?op=status&key=M         body {id, status: accepted|rejected|pending}   M = maintainer key
//
// Keys: private/keys.json ({"de": "…", …, "maintainer": "…"}), written by scripts/i18n-vet-deploy.sh.

declare(strict_types=1);
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
// Docker installs, the desktop app (file://) and the offline file call this cross-origin.
header('Access-Control-Allow-Origin: *');
header('Access-Control-Allow-Methods: GET, POST, OPTIONS');
header('Access-Control-Allow-Headers: Content-Type');
header('Access-Control-Max-Age: 86400');
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') { http_response_code(204); exit; }

const PRIVATE_DIR = __DIR__ . '/private';
const CATALOG_DIR = __DIR__ . '/catalog';
const LANGS = ['de', 'zh-CN', 'ru', 'es'];
const MAX_BODY = 8 * 1024;
const MAX_TEXT = 2000;
const RATE_PER_HOUR = 40;     // per IP hash
const RATE_GLOBAL_DAY = 3000; // all senders together
const STATUSES = ['pending', 'accepted', 'rejected'];

function fail(int $code, string $msg): never {
  http_response_code($code);
  header('Content-Type: application/json; charset=utf-8');
  echo json_encode(['ok' => false, 'error' => $msg], JSON_UNESCAPED_UNICODE);
  exit;
}
function ok(mixed $data): never {
  header('Content-Type: application/json; charset=utf-8');
  echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
  exit;
}
function readJsonFile(string $path, mixed $fallback): mixed {
  $raw = @file_get_contents($path);
  if ($raw === false) return $fallback;
  $v = json_decode($raw, true);
  return $v === null ? $fallback : $v;
}
function withLock(string $name, callable $fn): mixed {
  $h = fopen(PRIVATE_DIR . "/$name.lock", 'c');
  if ($h === false || !flock($h, LOCK_EX)) fail(503, 'busy, try again');
  try { return $fn(); } finally { flock($h, LOCK_UN); fclose($h); }
}
function writeAtomic(string $path, string $data): void {
  file_put_contents($path . '.tmp', $data);
  rename($path . '.tmp', $path);
}
function readBody(): array {
  $raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
  if ($raw === false || strlen($raw) > MAX_BODY) fail(413, 'too large');
  $b = json_decode($raw, true);
  if (!is_array($b)) fail(400, 'bad JSON');
  return $b;
}
/** Plain text only: no markup, no control characters except newlines, trimmed, capped. */
function cleanText(mixed $s, int $max): string {
  $s = is_string($s) ? $s : '';
  if (!mb_check_encoding($s, 'UTF-8')) return '';
  $s = strip_tags($s);
  $s = html_entity_decode($s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
  $s = strip_tags($s); // entities that decoded into tags
  $s = preg_replace('/[\x00-\x09\x0B-\x1F\x7F\x{200B}-\x{200F}\x{202A}-\x{202E}\x{2066}-\x{2069}\x{FEFF}]/u', '', $s) ?? '';
  $s = preg_replace("/\n{3,}/", "\n\n", $s) ?? '';
  return mb_substr(trim($s), 0, $max);
}
function looksLikeSpam(string $s): bool {
  return (bool) preg_match('~(https?://|www\.|javascript:|data:|<|>|\[url|\[link)~iu', $s);
}
/** The placeholder names of an ICU message — the same walk as format.ts / lib.mjs. */
function placeholders(string $text): array {
  $names = [];
  $scan = function (string $src) use (&$scan, &$names): void {
    $len = strlen($src); $i = 0;
    while ($i < $len) {
      if ($src[$i] !== '{') { $i++; continue; }
      if (!preg_match('/^[A-Za-z_][A-Za-z0-9_]*/', substr($src, $i + 1), $m)) { $i++; continue; }
      $name = $m[0]; $j = $i + 1 + strlen($name);
      while ($j < $len && $src[$j] === ' ') $j++;
      if ($j < $len && $src[$j] === '}') { $names[$name] = true; $i = $j + 1; continue; }
      if ($j >= $len || $src[$j] !== ',') { $i++; continue; }
      $j++; while ($j < $len && $src[$j] === ' ') $j++;
      if (!preg_match('/^[A-Za-z_][A-Za-z0-9_]*/', substr($src, $j), $tm)) { $i++; continue; }
      $type = $tm[0]; $j += strlen($type);
      while ($j < $len && $src[$j] === ' ') $j++;
      if ($j < $len && $src[$j] === '}') { $names[$name] = true; $i = $j + 1; continue; }
      if ($j >= $len || $src[$j] !== ',' || ($type !== 'plural' && $type !== 'select')) { $i++; continue; }
      $j++; $ok = true; $bodies = [];
      while (true) {
        while ($j < $len && ctype_space($src[$j])) $j++;
        if ($j < $len && $src[$j] === '}') { $j++; break; }
        if (!preg_match('/^(=\d+|[A-Za-z_][A-Za-z0-9_]*)/', substr($src, $j), $km)) { $ok = false; break; }
        $j += strlen($km[0]); while ($j < $len && $src[$j] === ' ') $j++;
        if ($j >= $len || $src[$j] !== '{') { $ok = false; break; }
        $depth = 0; $k = $j;
        for (; $k < $len; $k++) { if ($src[$k] === '{') $depth++; elseif ($src[$k] === '}') { $depth--; if ($depth === 0) break; } }
        if ($k >= $len) { $ok = false; break; }
        $bodies[] = substr($src, $j + 1, $k - $j - 1); $j = $k + 1;
      }
      if (!$ok) { $i++; continue; }
      $names[$name] = true;
      foreach ($bodies as $b) $scan($b);
      $i = $j;
    }
  };
  $scan($text);
  $out = array_keys($names); sort($out);
  return $out;
}
function ipHash(): string {
  return substr(hash('sha256', ($_SERVER['REMOTE_ADDR'] ?? '') . '|boardripper-contrib'), 0, 16);
}

$op = $_GET['op'] ?? 'contribute';
$keys = readJsonFile(PRIVATE_DIR . '/keys.json', []);

switch ($op) {
  case 'contribute': {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'POST');
    $b = readBody();
    $lang = is_string($b['lang'] ?? null) ? $b['lang'] : '';
    if (!in_array($lang, LANGS, true)) fail(400, 'unknown language');
    $key = is_string($b['key'] ?? null) ? $b['key'] : '';
    if (!preg_match('/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/', $key)) fail(400, 'bad key');
    $en = readJsonFile(CATALOG_DIR . '/en.json', []);
    if (!isset($en[$key]) || !is_string($en[$key])) fail(400, 'unknown text');
    $current = readJsonFile(CATALOG_DIR . "/$lang.json", []);
    $text = cleanText($b['text'] ?? '', MAX_TEXT);
    if ($text === '') fail(400, 'empty');
    if (mb_strlen($text) > max(400, 4 * mb_strlen($en[$key]))) fail(400, 'too long for this text');
    if (looksLikeSpam($text)) fail(400, 'no links or markup, please');
    if (isset($current[$key]) && $text === $current[$key]) fail(400, 'that is the current text');
    if (placeholders($text) !== placeholders($en[$key])) fail(400, 'keep every {placeholder} of the original');
    $doc = [
      'id' => bin2hex(random_bytes(6)),
      'lang' => $lang,
      'key' => $key,
      'text' => $text,
      'current' => is_string($current[$key] ?? null) ? $current[$key] : '',
      'shown' => cleanText($b['shown'] ?? '', MAX_TEXT),
      'en' => $en[$key],
      'by' => cleanText($b['by'] ?? '', 40),
      'client' => preg_replace('/[^A-Za-z0-9_-]/', '', (string) ($b['client'] ?? '')) ?: '',
      'version' => cleanText($b['version'] ?? '', 20),
      'build' => in_array($b['build'] ?? '', ['docker', 'lite', 'desktop', 'offline', 'dev'], true) ? $b['build'] : '',
      'at' => gmdate('c'),
      'ip' => ipHash(),
    ];
    if (looksLikeSpam($doc['by'])) $doc['by'] = '';
    $res = withLock('contrib', function () use ($doc, $lang) {
      // rate limits: per IP hash per hour, everyone per day
      $ratePath = PRIVATE_DIR . '/contrib-rate.json';
      $rate = readJsonFile($ratePath, []);
      $hour = gmdate('YmdH'); $day = gmdate('Ymd');
      $rate = array_filter($rate, fn($v, $k) => str_starts_with($k, $hour) || str_starts_with($k, 'day:' . $day), ARRAY_FILTER_USE_BOTH);
      $ipKey = $hour . ':' . $doc['ip'];
      if (($rate[$ipKey] ?? 0) >= RATE_PER_HOUR) return 'rate';
      if (($rate['day:' . $day] ?? 0) >= RATE_GLOBAL_DAY) return 'rate';
      // duplicate: same text for the same key and language already sent
      $logPath = PRIVATE_DIR . "/contrib-$lang.jsonl";
      $fh = @fopen($logPath, 'r');
      if ($fh) {
        while (($line = fgets($fh)) !== false) {
          $d = json_decode($line, true);
          if (is_array($d) && ($d['key'] ?? '') === $doc['key'] && ($d['text'] ?? '') === $doc['text']) { fclose($fh); return 'dup'; }
        }
        fclose($fh);
      }
      file_put_contents($logPath, json_encode($doc, JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
      $rate[$ipKey] = ($rate[$ipKey] ?? 0) + 1;
      $rate['day:' . $day] = ($rate['day:' . $day] ?? 0) + 1;
      writeAtomic($ratePath, json_encode($rate));
      return 'ok';
    });
    if ($res === 'rate') fail(429, 'too many corrections for now — thank you, try again later');
    if ($res === 'dup') ok(['ok' => true, 'duplicate' => true]);
    ok(['ok' => true, 'id' => $doc['id']]);
  }

  case 'stats': {
    $perLang = []; $total = 0; $who = [];
    $status = readJsonFile(PRIVATE_DIR . '/contrib-status.json', []);
    foreach (LANGS as $l) {
      $n = 0; $fh = @fopen(PRIVATE_DIR . "/contrib-$l.jsonl", 'r');
      if ($fh) { while (($line = fgets($fh)) !== false) { $d = json_decode($line, true); if (is_array($d) && ($status[$d['id']] ?? '') !== 'rejected') { $n++; $who[$d['client'] ?: $d['ip']] = true; } } fclose($fh); }
      $perLang[$l] = $n; $total += $n;
    }
    ok(['ok' => true, 'total' => $total, 'perLang' => $perLang, 'contributors' => count($who)]);
  }

  case 'list': {
    $lang = $_GET['lang'] ?? '';
    if (!in_array($lang, LANGS, true)) fail(400, 'unknown language');
    $k = (string) ($_GET['key'] ?? '');
    $allowed = ($k !== '' && ((isset($keys[$lang]) && hash_equals((string) $keys[$lang], $k)) || (isset($keys['maintainer']) && hash_equals((string) $keys['maintainer'], $k))));
    if (!$allowed) fail(403, 'not allowed');
    $status = readJsonFile(PRIVATE_DIR . '/contrib-status.json', []);
    $items = [];
    $fh = @fopen(PRIVATE_DIR . "/contrib-$lang.jsonl", 'r');
    if ($fh) {
      while (($line = fgets($fh)) !== false) {
        $d = json_decode($line, true);
        if (!is_array($d)) continue;
        unset($d['ip']);
        $d['status'] = $status[$d['id']] ?? 'pending';
        $items[] = $d;
      }
      fclose($fh);
    }
    ok(['ok' => true, 'items' => $items]);
  }

  case 'status': {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') fail(405, 'POST');
    $k = (string) ($_GET['key'] ?? '');
    if (!isset($keys['maintainer']) || !hash_equals((string) $keys['maintainer'], $k)) fail(403, 'not allowed');
    $b = readBody();
    $id = preg_replace('/[^a-f0-9]/', '', (string) ($b['id'] ?? ''));
    $st = (string) ($b['status'] ?? '');
    if ($id === '' || !in_array($st, STATUSES, true)) fail(400, 'bad id or status');
    withLock('contrib', function () use ($id, $st) {
      $path = PRIVATE_DIR . '/contrib-status.json';
      $status = readJsonFile($path, []);
      $status[$id] = $st;
      writeAtomic($path, json_encode($status));
      return null;
    });
    ok(['ok' => true]);
  }

  default:
    fail(400, 'unknown op');
}
