<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use RuntimeException;
use SebastianBergmann\CodeCoverage\CodeCoverage;
use SebastianBergmann\CodeCoverage\Data\RawCodeCoverageData;
use SebastianBergmann\CodeCoverage\Driver\Selector;
use SebastianBergmann\CodeCoverage\Filter;

/** Lines containing PHP tokens, excluding emitted markup, comments and tag delimiters. */
function phpTokenLines(string $source): array
{
    $lines = [];
    $line = 1;
    $source = str_replace(["\r\n", "\r"], "\n", $source);
    foreach (token_get_all($source) as $token) {
        $text = is_array($token) ? $token[1] : $token;
        $id = is_array($token) ? $token[0] : null;
        if (!in_array($id, [T_INLINE_HTML, T_WHITESPACE, T_COMMENT, T_DOC_COMMENT, T_OPEN_TAG, T_CLOSE_TAG], true)) {
            foreach (explode("\n", $text) as $offset => $part) {
                if (trim($part) !== '') $lines[$line + $offset] = true;
            }
        }
        $line += substr_count($text, "\n");
    }
    return $lines;
}

/** Build reports against verified original files, retaining zero-hit files in the scope. */
function reportData(array $scope, array $merged, array $sourceHashes, string $testId,
    string $sourceRoot = '/source', string $runtimeRoot = '/var/www/html'): CodeCoverage
{
    return reportDataByTest($scope, [$testId => $merged], $sourceHashes, $sourceRoot, $runtimeRoot);
}

/**
 * The same report with the hits of each test kept apart: lineCoverage() lists the tests that
 * executed each line, and executable ranges are expanded exactly as in the aggregate report.
 */
function reportDataByTest(array $scope, array|AttemptCoverage $byTest, array $sourceHashes,
    string $sourceRoot = '/source', string $runtimeRoot = '/var/www/html'): CodeCoverage
{
    $filter = new Filter;
    $originals = [];
    $allowed = [];
    foreach (array_keys($scope) as $runtimeFile) {
        if (!str_starts_with($runtimeFile, $runtimeRoot . '/')) {
            throw new RuntimeException("PHP file outside runtime root: $runtimeFile");
        }
        $relative = substr($runtimeFile, strlen($runtimeRoot) + 1);
        $original = $sourceRoot . '/' . $relative;
        if (realpath($original) !== $original || !is_file($original) ||
            ($source = file_get_contents($original)) === false ||
            !isset($sourceHashes['src/' . $relative]) ||
            !hash_equals($sourceHashes['src/' . $relative], hash('sha256', $source))) {
            throw new RuntimeException("Original PHP source is missing or changed: $relative. Update the installation and rerun coverage.");
        }
        $filter->includeFile($original);
        $allowed[$original] = phpTokenLines($source);
        $originals[$runtimeFile] = $original;
    }
    $coverage = new CodeCoverage((new Selector)->forLineCoverage($filter), $filter);
    $coverage->includeUncoveredFiles();
    $mapLines = static function (array $merged) use ($originals): RawCodeCoverageData {
        $raw = [];
        foreach ($merged as $runtimeFile => $lines) {
            if (!isset($originals[$runtimeFile])) {
                throw new RuntimeException("PHP file outside the discovered scope: $runtimeFile");
            }
            $raw[$originals[$runtimeFile]] = $lines;
        }
        return RawCodeCoverageData::fromLineCoverage($raw);
    };
    if ($byTest instanceof AttemptCoverage) {
        // Initialize executable lines once, including manifest files with no hits.
        // append=false applies the same filters without registering a test or any hits.
        $coverage->append($mapLines($byTest->inventory), 'inventory', append: false);
    }
    foreach ($byTest as $testId => $merged) {
        $coverage->append($mapLines($merged), (string) $testId);
    }
    // php-code-coverage expands executable ranges, including T_INLINE_HTML.
    // Filter after expansion and discovery, so neither can reintroduce markup.
    $data = $coverage->getData();
    $lines = $data->lineCoverage();
    foreach ($lines as $file => $hits) {
        $lines[$file] = array_filter(
            array_intersect_key($hits, $allowed[$file]),
            static fn(?array $tests): bool => $tests !== null
        );
    }
    $data->setLineCoverage($lines);
    $coverage->setData($data);
    $coverage->excludeUncoveredFiles();
    return $coverage;
}
