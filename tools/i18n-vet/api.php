<?php
// BoardRipper translation review — the whole server side. One file, no
// framework, no database: the catalogs are static files beside this script
// (`catalog/`), the reviewers' suggestions are JSON files under `private/`
// (denied to the web by .htaccess), and the only credential is the
// per-language key in the link. Anyone with the link can read and write;
// the maintainer filters what comes back (scripts/i18n/apply-vetting.mjs).
//
//   GET  api.php?op=list&lang=de&key=K          → {ok, suggestions: {key: doc}}
//   POST api.php?op=suggest&lang=de&key=K       body {key, action, text?, comment?, by, client}
//   POST api.php?op=withdraw&lang=de&key=K      body {key, client}   (own suggestions only)
//   GET  api.php?op=export&lang=de&key=K        → [doc, …]           (what apply-vetting reads)
//
// Keys: private/keys.json {"de": "…", "zh-CN": "…"} — written by deploy-vet.sh.

declare(strict_types=1);
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

const PRIVATE_DIR = __DIR__ . '/private';
const MAX_BODY = 16 * 1024;
const MAX_TEXT = 4000;
const MAX_DOCS = 20000;
const LANGS = ['de', 'zh-CN', 'ru', 'es'];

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

$op = $_GET['op'] ?? '';
$lang = $_GET['lang'] ?? '';
$key = $_GET['key'] ?? '';
if (!in_array($lang, LANGS, true)) fail(400, 'unknown language');

$keys = @json_decode((string) @file_get_contents(PRIVATE_DIR . '/keys.json'), true);
if (!is_array($keys) || !isset($keys[$lang]) || !is_string($keys[$lang])) fail(503, 'no key configured for this language');
if (!is_string($key) || !hash_equals($keys[$lang], $key)) fail(403, 'this link is not valid');

$latestPath = PRIVATE_DIR . "/$lang.latest.json";
$logPath = PRIVATE_DIR . "/$lang.jsonl";

function readLatest(string $path): array {
  $raw = @file_get_contents($path);
  $v = $raw === false ? [] : json_decode($raw, true);
  return is_array($v) ? $v : [];
}
function withLock(string $path, callable $fn): mixed {
  $h = fopen($path . '.lock', 'c');
  if ($h === false || !flock($h, LOCK_EX)) fail(503, 'busy, try again');
  try { return $fn(); } finally { flock($h, LOCK_UN); fclose($h); }
}
function readBody(): array {
  $raw = file_get_contents('php://input', false, null, 0, MAX_BODY + 1);
  if ($raw === false || strlen($raw) > MAX_BODY) fail(413, 'too large');
  $b = json_decode($raw, true);
  if (!is_array($b)) fail(400, 'bad JSON');
  return $b;
}
function clean(mixed $s, int $max): string {
  $s = is_string($s) ? $s : '';
  $s = preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $s) ?? '';
  return mb_substr(trim($s), 0, $max);
}
function validKey(mixed $k): bool {
  return is_string($k) && preg_match('/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/', $k) === 1;
}

switch ($op) {
  case 'list':
    ok(['ok' => true, 'suggestions' => readLatest($latestPath)]);

  case 'export':
    ok(array_values(readLatest($latestPath)));

  case 'suggest': {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST');
    $b = readBody();
    $k = $b['key'] ?? null;
    if (!validKey($k)) fail(400, 'bad key');
    $action = $b['action'] ?? '';
    if (!in_array($action, ['approve', 'edit'], true)) fail(400, 'bad action');
    $doc = [
      'lang' => $lang,
      'key' => $k,
      'action' => $action,
      'text' => clean($b['text'] ?? '', MAX_TEXT),
      'comment' => clean($b['comment'] ?? '', 1000),
      'by' => clean($b['by'] ?? '', 80),
      'client' => clean($b['client'] ?? '', 64),
      'src' => clean($b['src'] ?? '', 16),
      'base' => clean($b['base'] ?? '', MAX_TEXT),
      'at' => gmdate('c'),
      'ip' => hash('sha256', ($_SERVER['REMOTE_ADDR'] ?? '') . '|' . $lang), // for garbage filtering, not identity
    ];
    if ($doc['by'] === '') fail(400, 'name required');
    if ($action === 'edit' && $doc['text'] === '') fail(400, 'text required');
    withLock($latestPath, function () use ($latestPath, $logPath, $doc, $k) {
      $latest = readLatest($latestPath);
      if (!isset($latest[$k]) && count($latest) >= MAX_DOCS) fail(507, 'store full');
      $latest[$k] = $doc;
      file_put_contents($logPath, json_encode($doc, JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
      file_put_contents($latestPath . '.tmp', json_encode($latest, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
      rename($latestPath . '.tmp', $latestPath);
      return null;
    });
    ok(['ok' => true, 'doc' => $doc]);
  }

  case 'withdraw': {
    if ($_SERVER['REQUEST_METHOD'] !== 'POST') fail(405, 'POST');
    $b = readBody();
    $k = $b['key'] ?? null;
    if (!validKey($k)) fail(400, 'bad key');
    $client = clean($b['client'] ?? '', 64);
    withLock($latestPath, function () use ($latestPath, $logPath, $k, $client, $lang) {
      $latest = readLatest($latestPath);
      if (!isset($latest[$k])) return null;
      if ($client === '' || ($latest[$k]['client'] ?? '') !== $client) fail(403, 'only the person who made a suggestion can withdraw it');
      unset($latest[$k]);
      file_put_contents($logPath, json_encode(['lang' => $lang, 'key' => $k, 'action' => 'withdraw', 'client' => $client, 'at' => gmdate('c')], JSON_UNESCAPED_UNICODE) . "\n", FILE_APPEND | LOCK_EX);
      file_put_contents($latestPath . '.tmp', json_encode($latest, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT));
      rename($latestPath . '.tmp', $latestPath);
      return null;
    });
    ok(['ok' => true]);
  }

  default:
    fail(400, 'unknown op');
}
