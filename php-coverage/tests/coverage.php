<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;
use SebastianBergmann\CodeCoverage\Report\Clover;
use SebastianBergmann\CodeCoverage\Report\Html\Facade;

require '/opt/report/vendor/autoload.php';
require '/opt/pcov-tools/pcov_manifest_tools.php';
require __DIR__ . '/../v1/index.php';

function check(bool $ok, string $message): void
{
    if (!$ok) throw new RuntimeException($message);
}

function rejects(callable $action, string $message): void
{
    try {
        $action();
    } catch (RuntimeException $error) {
        check(str_contains($error->getMessage(), $message), $error->getMessage());
        return;
    }
    throw new RuntimeException("Expected rejection: $message");
}

function checkPartialCoverage(array $scope, array $records, array $hashes, string $original, string $runtime): void
{
    $aggregate = Php\reportData($scope, $records['merged'], $hashes, 'suite', $original, $runtime);
    $attributed = Php\reportDataByTest($scope, $records['byAttempt'], $hashes, $original, $runtime);
    $hasUnused = isset($scope["$runtime/unused.php"]);
    foreach ([$aggregate, $attributed] as $coverage) {
        $report = $coverage->getReport();
        check($report->numberOfExecutedLines() === 3 && $report->numberOfExecutableLines() === ($hasUnused ? 5 : 4),
            'Aggregate and per-test reports must retain the full executable inventory');
        $lines = $coverage->getData()->lineCoverage();
        check($lines["$original/mixed.phtml"][5] === [] && (!$hasUnused || $lines["$original/unused.php"][2] === []),
            'Missed lines must remain executable without test owners');
    }
}

// Each test run has a disposable container.
$root = '/tmp/coverage';
mkdir($root);
$collection = new Php\Collection($root, $root);
$run = str_repeat('a', 32);
$attempt = str_repeat('b', 32);
check($collection->acquire($run) === null, 'Warm-up accepted before start');
file_put_contents("$root/run.json", json_encode(['id' => $run]));
rejects($collection->start(...), 'Prepare the run');
file_put_contents("$root/collector.json", '{}');
file_put_contents("$root/run.json", '{"id":"invalid"}');
rejects($collection->start(...), 'Prepare the run');
file_put_contents("$root/run.json", json_encode(['id' => $run]));
$collection->start();
foreach ([null, [], '', "$run\n", $attempt] as $token) {
    check($collection->acquire($token) === null, 'Accepted missing, malformed or stale token');
}
$lock = $collection->acquire($run);
check(is_resource($lock), 'Active request refused');
$other = $collection->acquire($run);
check(is_resource($other), 'Concurrent requests must share a lock');
fclose($other);
$probe = fopen("$root/collection.lock", 'c+');
check(!flock($probe, LOCK_EX | LOCK_NB), 'Reporting could race an export');
fclose($probe);
fclose($lock);
$child = proc_open([PHP_BINARY, '-r', <<<'CODE'
require $argv[1];
$lock = (new MageLens\Core\PhpCoverage\V1\Collection($argv[2], $argv[2]))->acquire($argv[3]);
echo "ready\n";
usleep(150000);
touch($argv[2] . '/exported');
fclose($lock);
CODE, __DIR__ . '/../v1/index.php', $root, $run], [1 => ['pipe', 'w']], $pipes);
check(fgets($pipes[1]) === "ready\n", 'Request process failed');
$collection->stop();
check(is_file("$root/exported"), 'Stop must drain requests');
fclose($pipes[1]);
check(proc_close($child) === 0, 'Request export failed');
$collection->stop();
check($collection->acquire($run) === null, 'Accepted request after stop');

$runtime = "$root/runtime";
$original = "$root/original";
$raw = "$root/raw";
mkdir($runtime);
mkdir($original);
mkdir($raw);
$files = [
    'mixed.phtml' => <<<'SOURCE'
<?php
if ($flag) {
    $label = 'yes';
} else {
    $label = 'no';
}
?>
<div>Markup</div>
<?= $label ?>
SOURCE,
    'unused.php' => "<?php\n\$unused = 1;\n",
];
foreach ($files as $file => $text) {
    file_put_contents("$original/$file", $text);
    file_put_contents("$runtime/$file", str_replace('Markup', 'Instrumented', $text));
    $hashes["src/$file"] = hash('sha256', $text);
}
$mixed = "$runtime/mixed.phtml";
$scope = pcov_manifest_source_inventory([$mixed, "$runtime/unused.php"]);
$deployment = str_repeat('e', 64);
$state = ['identity' => ['id' => $deployment], 'scope' => $scope, 'manifest' => null];
$read = static fn() => Php\mergeRecords($raw, $run, $state, $deployment);
rejects($read, 'Missing or failed');
$execute = static function (bool $flag) use ($mixed): void {
    pcov\clear();
    pcov\start();
    ob_start();
    include $mixed;
    ob_end_clean();
    pcov\stop();
};
$collect = static function (string $name, bool $flag, ?string $owner, array $state) use ($execute, $raw, $run): void {
    $execute($flag);
    Php\exportRecord("$raw/$name", $run, $state, ['attempt' => $owner]);
};
// MarkoLens collects the current request directly and reports against the same source tree.
$execute(true);
$local = pcov\collect(pcov\inclusive, array_keys($scope));
$localHashes = ['src/mixed.phtml' => $scope[$mixed], 'src/unused.php' => $scope["$runtime/unused.php"]];
$localLines = Php\reportData($scope, $local, $localHashes, 'HTTP', $runtime, $runtime)->getData()->lineCoverage();
check(!empty($localLines[$mixed][3]) && $localLines[$mixed][5] === [] && $localLines["$runtime/unused.php"][2] === [],
    'Request-local coverage lost an executed, missed or unvisited line');
$collect('first', true, $attempt, $state);
checkPartialCoverage($scope, $read(), $hashes, $original, $runtime);
$collect('second', false, null, $state);
$ownersByName = [];
$result = Php\mergeRecords($raw, $run, $state, $deployment,
    static function (string $name, array $metadata, array $paths) use (&$ownersByName): void {
        check(isset($paths[$name]), 'Missing path for adapter');
        $ownersByName[$name] = $metadata['attempt'];
    });
check($ownersByName === ['first' => $attempt, 'second' => null], 'Missing adapter metadata');
check(!isset($result['merged']["$runtime/unused.php"]), 'Unvisited file should require discovery');
check($result['merged'][$mixed][3] === 1 && $result['merged'][$mixed][5] === 1, 'Lost a branch during merge');
$report = Php\reportData($scope, $result['merged'], $hashes, 'fixture', $original, $runtime);
$lines = $report->getData()->lineCoverage();
check($lines["$original/unused.php"][2] === [], 'Lost unvisited PHP');
check(!isset($lines["$original/mixed.phtml"][8]) && !empty($lines["$original/mixed.phtml"][9]), 'Mixed markup incorrect');
check(Php\phpTokenLines("<?php\r\n/* comment */\r\necho 'yes';\r\n?>\r\nhtml") === [3 => true], 'CRLF handling');
(new Facade)->process($report->getReport(), "$root/html");
$stylesheet = file_get_contents("$root/html/_css/style.css");
check(str_ends_with(file_get_contents('/shared-coverage/assets/php-code-coverage.css'), $stylesheet),
    'Refresh the shared report stylesheet from the locked php-code-coverage release');
$xml = new SimpleXMLElement((new Clover)->process($report->getReport()));
check((int) $xml->project->metrics['statements'] === array_sum(array_map('count', $lines)), 'Clover denominator changed');
check(count($xml->xpath("//file[@name='$original/unused.php']/line[@num='2' and @count='0']")) === 1, 'Missing uncovered Clover line');
$tests = Php\reportDataByTest($scope, $result['byAttempt'], $hashes, $original, $runtime)->getData();
$owners = static fn(int $line) => array_values(array_intersect_key($tests->testIds(), $tests->lineCoverage()["$original/mixed.phtml"][$line]));
check($owners(3) === [$attempt] && $owners(5) === ['unattributed'], 'Mixed test owners');
check($owners(9) === [$attempt, 'unattributed'], 'Lost a shared line');
check(!isset($result['byAttempt'][$attempt][$mixed][5]) && !isset($result['byAttempt']['unattributed'][$mixed][3]),
    'Attempt maps should contain only their own hits');

$metadata = json_decode(file_get_contents("$raw/first.json"), true);
foreach (['run' => $attempt, 'pcov' => '0.0', 'attempt' => 'bad', 'phpCoverageVersion' => 2] as $key => $value) {
    file_put_contents("$raw/first.json", json_encode([$key => $value] + $metadata));
    rejects($read, match ($key) {
        'attempt' => 'test attempt', 'phpCoverageVersion' => 'metadata version', default => 'Stale request',
    });
}
unset($metadata['phpCoverageVersion']);
file_put_contents("$raw/first.json", json_encode($metadata));
check($read()['merged'] === $result['merged'], 'Legacy request changed');
touch("$raw/second.error");
rejects($read, 'Missing or failed');
unlink("$raw/second.error");
// Only a positive child PID can follow a dot in a request name.
foreach (['worker.abc', 'first.abc', 'worker.0', '.hidden', 'worker.1.2'] as $name) {
    rejects(fn() => $collect($name, true, $attempt, $state), 'Invalid PHP request record name');
    check(!file_exists("$raw/$name.pcov") && !file_exists("$raw/$name.json"), 'Rejected name produced artifacts');
    copy("$raw/first.json", "$raw/$name.json");
    rejects($read, 'Missing native');
    copy("$raw/first.pcov", "$raw/$name.pcov");
    rejects($read, 'Invalid PHP request record name');
    unlink("$raw/$name.pcov");
    unlink("$raw/$name.json");
}
$collect('first.42', true, $attempt, $state);
file_put_contents("$raw/first.extra.json", json_encode(['run' => $run, 'hits' => []]));
file_put_contents("$raw/first.42.extra.json", '{}');
check(isset($read()['paths']['first.42']), 'Lost child export or rejected platform sidecars');
unlink("$raw/first.42.extra.json");
unlink("$raw/first.42.pcov");
rejects($read, 'Missing native');
unlink("$raw/first.42.json");
$wrong = str_repeat('f', 64);
rejects(fn() => Php\mergeRecords($raw, $run, $state, $wrong), 'Deployment changed');
rejects(fn() => Php\mergeRecords($raw, $run, ['identity' => ['id' => $wrong]] + $state, $wrong), 'identity mismatch');
foreach ([[], [$mixed => $wrong]] as $invalidScope) {
    rejects(fn() => Php\mergeRecords($raw, $run, ['scope' => $invalidScope] + $state, $deployment), 'Changed or out-of-scope');
}
rejects(fn() => Php\reportData($scope, ['/outside' => []], $hashes, 'fixture', $original, $runtime), 'outside');
rejects(fn() => Php\reportData(['/outside' => true], [], $hashes, 'fixture', $original, $runtime), 'outside');
file_put_contents("$original/unused.php", "<?php echo 2;");
rejects(fn() => Php\reportData($scope, [], $hashes, 'fixture', $original, $runtime), 'missing or changed');
file_put_contents("$original/unused.php", $files['unused.php']);
rename("$original/unused.php", "$original/link.php");
symlink("$original/link.php", "$original/unused.php");
rejects(fn() => Php\reportData($scope, [], $hashes, 'fixture', $original, $runtime), 'missing or changed');
unlink("$original/unused.php");
rename("$original/link.php", "$original/unused.php");

// Bootstrap only the discovered file, then exercise a real hit-only export.
$manifest = "$root/manifest.pcov";
pcov_manifest_bootstrap($manifest, $deployment, array_values($result['paths']));
$reuse = ['scope' => [$mixed => $scope[$mixed]], 'manifest' => $manifest, 'records' => 'compressed'] + $state;
rejects(fn() => Php\mergeRecords($raw, $run, ['records' => 'raw'] + $reuse, $deployment), 'Expected manifest hit');
check(!is_file("$manifest.invalid"), 'Explicit discovery must not invalidate an unrelated manifest');
foreach (glob("$raw/*") as $path) unlink($path);
$missing = "$root/missing.pcov";
$fallback = ['manifest' => $missing] + $reuse;
$collect('fallback', true, $attempt, $fallback);
$metadata = json_decode(file_get_contents("$raw/fallback.json"), true);
check($metadata['reason'] === 'manifest-open', 'Expected a real manifest-open fallback');
// The native reason remains authoritative even if the sidecar claims full discovery.
file_put_contents("$raw/fallback.json", json_encode(['reason' => 'explicit-full', 'mode' => 'full'] + $metadata));
rejects(fn() => Php\mergeRecords($raw, $run, ['manifest' => null] + $fallback, $deployment), 'Expected full discovery');
rejects(fn() => Php\mergeRecords($raw, $run, $fallback, $deployment), 'Native full fallback');
check(is_file("$missing.invalid"), 'Missing manifest was not fenced');
copy($manifest, $missing);
unlink("$missing.invalid");
rejects(fn() => Php\mergeRecords($raw, $run, $fallback, $deployment), 'Native full fallback');
check(is_file("$missing.invalid"), 'Restoring the manifest hid its earlier failure');
unlink("$raw/fallback.pcov.gz");
unlink("$raw/fallback.json");
$collect('first', true, $attempt, $reuse);
rejects($read, 'storage');
$hits = Php\mergeRecords($raw, $run, $reuse, $deployment);
rejects(fn() => Php\mergeRecords($raw, $run, ['manifest' => null] + $reuse, $deployment), 'Expected full discovery');
rejects(fn() => Php\mergeRecords($raw, $run, ['scope' => $scope] + $reuse, $deployment), 'manifest does not match');
check($hits['merged'][$mixed][5] === -1 && $hits['byAttempt'][$attempt][$mixed][3] === 1, 'Manifest lost zero or hit lines');
check(!isset($hits['byAttempt'][$attempt][$mixed][5]), 'A missed branch was copied into a hit-only export');
checkPartialCoverage($reuse['scope'], $hits, $hashes, $original, $runtime);
unlink("$raw/first.json");
rejects(fn() => Php\mergeRecords($raw, $run, $reuse, $deployment), 'Missing PHP request metadata');
file_put_contents("$raw/first.pcov.gz", 'plain');
rejects(fn() => Php\mergeRecords($raw, $run, $reuse, $deployment), 'Invalid gzip header');
echo "PASS: request locks, native records, source verification, PHP lines, Clover and attribution\n";
