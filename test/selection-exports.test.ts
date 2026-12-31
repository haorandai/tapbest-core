import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CORE_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SRC_DIR = path.join(CORE_ROOT, 'src');

/**
 * Strip JS/TS comments and string/template literals so identifier scans only inspect code tokens.
 */
function stripCommentsAndStrings(source: string): string {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      i++;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i++; break; }
        i++;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Extract all static import/export specifiers, dynamic import() specifiers, and require() specifiers.
 * Comments are stripped first so doc examples are not mistaken for imports.
 */
function extractModuleSpecifiers(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ');
  const specs: string[] = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of withoutComments.matchAll(re)) {
      specs.push(match[1]!);
    }
  }
  return specs;
}

function collectTransitiveGraph(entryRelPath: string): { files: string[]; edges: Array<{ from: string; specifier: string }> } {
  const visited = new Set<string>();
  const edges: Array<{ from: string; specifier: string }> = [];
  const queue = [entryRelPath];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    const fullPath = path.join(SRC_DIR, current);
    const source = readFileSync(fullPath, 'utf8');
    for (const specifier of extractModuleSpecifiers(source)) {
      edges.push({ from: current, specifier });
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(current), specifier));
        const withExt = resolved.endsWith('.ts') ? resolved : `${resolved}.ts`;
        if (!visited.has(withExt)) queue.push(withExt);
      }
    }
  }

  return { files: [...visited].sort(), edges };
}

test('package.json exposes ., ./selection, ./sync-doc, ./merchant-caveats, ./extended-merchants, ./extended-cards, ./ledger-import, and ./fixtures/* subpaths', () => {
  const pkg = JSON.parse(readFileSync(path.join(CORE_ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(pkg.exports, {
    '.': './src/index.ts',
    './selection': './src/selection.ts',
    './sync-doc': './src/sync-doc.ts',
    './merchant-caveats': './src/merchant-caveats.ts',
    './extended-merchants': './src/extended-merchants.ts',
    './extended-cards': './src/extended-cards.ts',
    './ledger-import': './src/statement-import.ts',
    './fixtures/*': './fixtures/*',
  });
  assert.ok(pkg.devDependencies?.tsx, 'cardwise-core must declare tsx in devDependencies');
});

test('src/selection.ts transitive import graph has zero external, Node, or browser/DOM imports or references', () => {
  const { files, edges } = collectTransitiveGraph('selection.ts');
  assert.ok(files.length >= 18, `expected selection.ts + pure modules, got ${files.length}: ${files.join(', ')}`);

  const forbiddenSpecifiers = /^(?:csv-parse(?:\/|$)|ofx-js(?:\/|$)|node:|chrome(?:\/|$)|window(?:\/|$)|document(?:\/|$))/;
  for (const { from, specifier } of edges) {
    assert.equal(
      forbiddenSpecifiers.test(specifier),
      false,
      `forbidden import '${specifier}' found in ${from}`,
    );
    assert.ok(
      specifier.startsWith('./'),
      `selection graph must only use local ./ imports; found '${specifier}' in ${from}`,
    );
    assert.notEqual(
      specifier.replace(/\.ts$/, ''),
      './statement-import',
      `selection graph must never pull in statement-import (found in ${from})`,
    );
  }

  assert.equal(files.includes('statement-import.ts'), false, 'statement-import.ts must not be reachable from selection.ts');

  for (const file of files) {
    const source = readFileSync(path.join(SRC_DIR, file), 'utf8');
    const codeOnly = stripCommentsAndStrings(source);
    const forbiddenGlobals = codeOnly.match(/\b(?:chrome|window|document)\b/g);
    assert.equal(
      forbiddenGlobals,
      null,
      `forbidden browser/extension global reference(s) ${JSON.stringify(forbiddenGlobals)} in ${file}`,
    );
  }
});

test('tapbest-core/selection exports core selection and 5 promoted pure modules without statement-import', async () => {
  const selection = await import('tapbest-core/selection');
  const expectedSymbols = [
    // Existing selection primitives
    'selectCashCards',
    'calculateRecommendations',
    'parseWalletStore',
    'normalizedMerchantHost',
    // Promoted IMP-09 modules
    'siteCategoryRules',
    'retiredMerchantDomains',
    'suggestCategoryFromHost',
    'normalizeSiteInput',
    'parseCategoryOverrides',
    'resolveSiteCategory',
    'AI_PROVENANCE_LABEL',
    'CLASSIFIER_ROUTE',
    'CLASSIFIER_TIMEOUT_MS',
    'classifierRequestBody',
    'AI_CATEGORIES',
    'AI_FLAGS',
    'AI_SOURCES',
    'isClassifiableHost',
    'parseClassifierResponse',
    'classifyMerchant',
    'MAX_CACHED_ANSWERS',
    'createAnswerCache',
    'reminderSites',
    'reminderOrigins',
    'reminderSite',
    'parseReminderPreferences',
    'deriveQuietReminder',
    'createQuietReminderController',
    'rewardRange',
    'paymentInstruction',
    'summarizeSelection',
    // IMP-15 starter cards & rotating bonus
    'STARTER_CARD_TEMPLATES',
    'createCardFromTemplate',
    'isRotatingBonus',
    // Sprint 4A instant ranking & Live Activity compact contract
    'rankInstantCards',
    'buildLiveActivitySnapshot',
    'buildLiveActivityCategoryBundle',
    'LIVE_ACTIVITY_BUNDLE_CATEGORIES',
    'sanitizeLiveActivityText',
    'LIVE_ACTIVITY_SCHEMA_VERSION',
    'LIVE_ACTIVITY_LIMITS',
  ];
  for (const symbol of expectedSymbols) {
    assert.ok(symbol in selection, `expected ${symbol} to be exported from tapbest-core/selection`);
  }

  // Statement import symbols must NOT be exported from ./selection
  for (const excluded of ['parseStatementCsv', 'parseStatementOfx', 'parsePayPalActivityCsv']) {
    assert.equal(excluded in selection, false, `${excluded} must not be exported from tapbest-core/selection`);
  }

  // Dedicated ./ledger-import subpath must export statement import parsers
  const ledgerImport = await import('tapbest-core/ledger-import');
  assert.equal(typeof ledgerImport.parseStatementCsv, 'function');
  assert.equal(typeof ledgerImport.parseStatementOfx, 'function');
  assert.equal(typeof ledgerImport.parsePayPalActivityCsv, 'function');
});
