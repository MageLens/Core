<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use RuntimeException;
use SebastianBergmann\CodeCoverage\Report\Html\Facade;
use SebastianBergmann\CodeCoverage\Report\Clover;

function linkOverview(string $directory): void
{
    // Add an overview breadcrumb to each native PHP view, including the class and dashboard views.
    foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($directory, \FilesystemIterator::SKIP_DOTS)) as $page) {
        if ($page->getExtension() !== 'html') continue;
        $relativePath = substr($page->getPathname(), strlen($directory) + 1);
        $overview = str_repeat('../', 1 + substr_count($relativePath, '/')) . 'index.html#by-language';
        $html = file_get_contents($page->getPathname());
        $breadcrumbs = '<ol class="breadcrumbs">';
        $navigation = $breadcrumbs . "\n    <li><a href=\"$overview\">Coverage report</a></li>";
        $html = preg_replace('~' . preg_quote($breadcrumbs, '~') . '~', $navigation, $html, 1, $replaced);
        if ($replaced !== 1 || file_put_contents($page->getPathname(), $html) === false) {
            throw new RuntimeException("Could not link the PHP page to the coverage overview: $relativePath");
        }
    }
}

function writeReportFile(string $file, array $data, bool $pretty = true, bool $newline = true): void
{
    $json = json_encode($data, JSON_THROW_ON_ERROR | ($pretty ? JSON_PRETTY_PRINT : 0)) . ($newline ? "\n" : '');
    if (file_put_contents($file, $json) !== strlen($json)) throw new RuntimeException("Cannot write $file");
}

/** Drain collection and verify the live deployment before publishing the native report. */
function reportCoverage(callable $identity, bool $commands, bool $html = false, bool $attribution = false,
    array $omit = [], ?callable $beforeMerge = null, ?callable $drift = null, ?callable $validated = null,
    ?callable $failed = null, string $directory = '/coverage', string $stateDirectory = '/pcov-state',
    string $sourceRoot = '/source', string $runtimeRoot = '/var/www/html'): void
{
    (new Collection($directory, $stateDirectory))->stop();
    $runData = json_decode(file_get_contents("$directory/run.json"), true, flags: JSON_THROW_ON_ERROR);
    $run = $runData['id'];
    $state = json_decode(file_get_contents("$directory/collector.json"), true, flags: JSON_THROW_ON_ERROR);
    if (!validId($run)) throw new RuntimeException('Invalid PHP coverage run');
    $raw = "$directory/raw/php/$run";
    if ($beforeMerge) $beforeMerge($runData, $raw);
    $paths = requiredRecordPaths($raw, $state['records'] ?? null,
        $failed ? static fn(array $errors) => $failed($runData, $errors) : null);
    $current = $identity()['identity'];
    if ($drift && $current['id'] !== $state['identity']['id']) {
        $drift($runData, $state['identity']['document'], $current['document']);
    }
    $requests = $commandRecords = [];
    $onRecord = static function (string $name, array $metadata, array $records)
        use (&$requests, &$commandRecords, $commands, $omit): void {
        foreach ($omit as $field) unset($metadata[$field]);
        if (array_key_exists('commandId', $metadata)) {
            $id = $metadata['commandId'];
            if (!$commands || !validId($id) || !preg_match('/^' . $id . '(?:\.[1-9][0-9]*)?$/D', $name)
                || !isset($records[$id])) {
                throw new RuntimeException('CLI record identifier mismatch');
            }
            if ($name === $id) $commandRecords[] = $metadata;
        } else {
            $requests[] = $metadata;
        }
    };
    $result = mergeRecordPaths($paths, $raw, $run, $state, $current['id'], $onRecord);
    publishManifest($state, $result);
    $merged = $result['merged'];
    $runner = ($runData['runner'] ?? 'cypress') === 'playwright' ? 'Playwright' : 'Cypress';
    $label = $runner . ($commands ? '' : ' HTTP') . " run $run";
    $coverage = reportData($state['scope'], $merged, $runData['sources'], $label, $sourceRoot, $runtimeRoot);
    $report = $coverage->getReport();
    $output = "$directory/php";
    if ($html) {
        (new Facade)->process($report, $output);
        linkOverview($output);
    }
    (new Clover)->process($report, "$output/clover.xml");
    $total = $report->numberOfExecutableLines();
    $covered = $report->numberOfExecutedLines();
    $percent = $total ? 100 * $covered / $total : 0;
    writeReportFile("$output/coverage-summary.json", [
        'run' => $run, 'metric' => 'lines', 'lineScope' => 'php-only', 'sourceRoot' => $sourceRoot,
        'total' => $total, 'covered' => $covered, 'percent' => round($percent, 2), 'requests' => $requests,
        ...($commands ? ['commands' => $commandRecords] : []),
        'collection' => $state['manifest'] ? 'manifest' : 'full-discovery',
        'deploymentId' => $state['identity']['id'], 'manifest' => $state['manifestTarget'],
        'cache' => array_count_values(array_column([...$requests, ...$commandRecords], 'cache')),
        'undiscovered' => array_values(array_diff(array_keys($state['scope']), array_keys($merged))),
    ]);
    $prefix = strlen($sourceRoot) + 1;
    if ($attribution && glob("$directory/raw/attempts/*.json")) {
        $byTest = reportDataByTest($state['scope'], $result['byAttempt'], $runData['sources'], $sourceRoot, $runtimeRoot)->getData();
        $owners = [];
        foreach ($byTest->lineCoverage() as $file => $hits) {
            foreach ($hits as $line => $tests) {
                if ($tests) $owners[substr($file, $prefix)][$line] = array_keys($tests);
            }
        }
        writeReportFile("$output/attribution.json", ['tests' => (object) $byTest->testIds(), 'lines' => (object) $owners], false);
    }
    writeReportFile("$output/merged-lines.json", $merged, newline: false);
    $lines = [];
    foreach ($coverage->getData()->lineCoverage() as $file => $hits) {
        $lines[substr($file, $prefix)] = (object) array_map(static fn(?array $tests): int => $tests ? 1 : 0, $hits);
    }
    writeReportFile("$output/line-coverage.json", $lines);
    if ($validated) $validated($runData);
    $cli = $commands ? ' and ' . count($commandRecords) . ' CLI' : '';
    printf("PHP: %d/%d lines (%.2f%%), %d HTTP%s records\n", $covered, $total, $percent, count($requests), $cli);
}
