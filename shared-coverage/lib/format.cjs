// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

function formatPercent(percent, status) {
    if (percent === null) return status === 'inventory_only' ? 'N/A (inventory only)' : 'N/A';
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('Invalid coverage percentage');
    return `${percent.toFixed(2)}%`;
}

function checkTotals({covered, total}) {
    if (!Number.isSafeInteger(covered) || !Number.isSafeInteger(total) || covered < 0 || covered > total)
        throw new Error('Invalid coverage totals');
}

function formatRatio(metric, {allowEmpty = false} = {}) {
    checkTotals(metric);
    if (!metric.total && allowEmpty) return formatPercent(null);
    if (!metric.total) throw new Error('Empty coverage denominator');
    return formatPercent(100 * metric.covered / metric.total);
}

module.exports = {escapeHtml, formatPercent, checkTotals, formatRatio};
