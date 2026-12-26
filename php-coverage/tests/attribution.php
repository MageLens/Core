<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use MageLens\Core\PhpCoverage\V1 as Php;

require '/opt/report/vendor/autoload.php';
require '/opt/pcov-tools/pcov_manifest_tools.php';
require __DIR__ . '/../v1/index.php';

function check(bool $ok, string $message): void
{
    if (!$ok) throw new RuntimeException($message);
}

/** Discover every file once, then export only the requested files against the manifest. */
function fixture(string $root, array $sources, array $visited, int $attempts): array
{
    mkdir($root);
    mkdir("$root/raw");
    $run = str_repeat('a', 32);
    $id = str_repeat('e', 64);
    $hashes = $files = [];
    foreach ($sources as $name => $source) {
        file_put_contents("$root/$name", $source);
        $hashes["src/$name"] = hash('sha256', $source);
        $files[] = "$root/$name";
    }
    $scope = pcov_manifest_source_inventory($files);
    $state = ['scope' => $scope, 'identity' => ['id' => $id], 'manifest' => null];
    $export = static function (array $names, string $base, array $state) use ($root, $run): void {
        $flag = false;
        pcov\clear();
        pcov\start();
        foreach ($names as $name) include "$root/$name";
        pcov\stop();
        Php\exportRecord($base, $run, $state, []);
    };
    $export(array_keys($sources), "$root/full", $state);
    $state['manifest'] = "$root/manifest.pcov";
    pcov_manifest_bootstrap($state['manifest'], $id, ["$root/full.pcov"]);
    $export($visited, "$root/hits", $state);
    $metadata = json_decode(file_get_contents("$root/hits.json"), true, flags: JSON_THROW_ON_ERROR);
    check($metadata['mode'] === 'hit-only', 'Expected native manifest reuse');
    // Equal hits, distinct owners. Reuse the immutable native bytes across all attempts.
    for ($i = 0; $i < $attempts; $i++) {
        link("$root/hits.pcov", "$root/raw/$i.pcov");
        $metadata['attempt'] = sprintf('%032x', $i);
        file_put_contents("$root/raw/$i.json", json_encode($metadata, JSON_THROW_ON_ERROR));
    }
    return [$scope, $hashes, Php\mergeRecords("$root/raw", $run, $state, $id)];
}

// Static analysis counts the global declaration. PCOV only reports the return.
foreach ([0, 1] as $executed) {
    $root = "/tmp/global-$executed";
    [$scope, $hashes, $records] = fixture($root, [
        'visited.php' => "<?php\nreturn 1;\n",
        'unused.php' => "<?php\nglobal \$x;\nreturn 2;\n",
    ], $executed ? ['visited.php'] : [], 1);
    $aggregate = Php\reportData($scope, $records['merged'], $hashes, 'suite', $root, $root);
    $attributed = Php\reportDataByTest($scope, $records['byAttempt'], $hashes, $root, $root);
    foreach ([$aggregate, $attributed] as $coverage) {
        $report = $coverage->getReport();
        check($report->numberOfExecutedLines() === $executed && $report->numberOfExecutableLines() === 2,
            'Zero-hit files must retain the native line inventory');
        check($coverage->getData()->lineCoverage()["$root/unused.php"] === [3 => []], 'Unexpected global line or owner');
    }
    check(array_values($attributed->getData()->testIds()) === ($executed ? [str_repeat('0', 32)] : []),
        'The shared inventory must not register a test');
}

// Duplicating 300 missed lines per file per attempt previously required over 300 MiB.
$root = '/tmp/partial';
$sources = [];
for ($i = 0; $i < 50; $i++) {
    $sources["file$i.php"] = "<?php\nif (\$flag) {\n" . str_repeat("    \$x = 1;\n", 300) . "}\n";
}
[$scope, $hashes, $records] = fixture($root, $sources, array_keys($sources), 500);
$peak = memory_get_peak_usage(true);
check(count($records['byAttempt']) === 500, 'Lost attempts');
foreach ($records['byAttempt'] as $files) {
    check(count($files) === 50, 'Lost files');
    foreach ($files as $hits) check(!in_array(-1, $hits, true), 'Copied missed lines into an attempt');
}
$data = Php\reportDataByTest($scope, $records['byAttempt'], $hashes, $root, $root)->getData();
check(count($data->testIds()) === 500, 'Incorrect number of test owners');
check(count($data->lineCoverage()) === 50, 'Missing partial files');
foreach ($data->lineCoverage() as $lines) {
    check(count($lines[2]) === 500 && $lines[3] === [], 'Lost a hit or attributed a missed line');
}
printf("PASS: native zero-hit inventory and 500 attempts across 50 files (peak merge %.1f MiB, report %.1f MiB)\n",
    $peak / 1048576, memory_get_peak_usage(true) / 1048576);
