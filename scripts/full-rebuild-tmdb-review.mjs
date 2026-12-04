import fs from 'node:fs/promises';
import path from 'node:path';
import { rehearseFullRebuildRestore } from './full-rebuild-restore-rehearsal.mjs';
import { TMDB_REFERENCE_PATH, validateTmdbBaselineReference } from './tmdb-baseline-reference.mjs';
import { buildSearchIndexRunReport, evaluateSearchIndexRunReport } from './search-index-observability.mjs';

const MIN_BROAD_ENTRIES = 2000;
const MAX_CANDIDATE_AGE_MS = 3 * 24 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 60 * 1000;
function requireCondition(condition, code) {
  if (!condition) throw new Error(code);
}
function canonicalKeys(entries, code) {
  requireCondition(Array.isArray(entries), code);
  const keys = new Set();
  for (const entry of entries) {
    requireCondition(entry && ['movie', 'series'].includes(entry.type) &&
      Number.isInteger(entry.tmdbId) && entry.tmdbId > 0, code);
    const key = entry.type + ':' + entry.tmdbId;
    requireCondition(!keys.has(key), code);
    keys.add(key);
  }
  return keys;
}

// This is an offline quality review, not a new scan or publication authorization.
// Candidate and scan provenance must be verified by a future trusted executor.
export function reviewRebuiltTmdbSearch({ reference, currentIndex, broadEntries, scans, now = Date.now() }) {
  validateTmdbBaselineReference(reference);
  const capturedAt = Date.parse(reference.capturedAt);
  requireCondition(Number.isFinite(now) && capturedAt <= now + CLOCK_TOLERANCE_MS,
    'TMDB_REBUILD_REFERENCE_TIME_INVALID');
  const generatedAt = Date.parse(currentIndex?.generatedAt);
  requireCondition(Number.isFinite(generatedAt) && generatedAt > capturedAt &&
    generatedAt <= now + CLOCK_TOLERANCE_MS && now - generatedAt <= MAX_CANDIDATE_AGE_MS,
    'TMDB_REBUILD_CANDIDATE_TIME_INVALID');
  requireCondition(currentIndex?.kind === 'search-index' && currentIndex.source === 'tmdb' &&
    currentIndex.version === 1 && currentIndex.country === 'DE' &&
    currentIndex.coverage?.mode === 'provider-discover' &&
    Array.isArray(currentIndex.entries) && currentIndex.count === currentIndex.entries.length,
    'TMDB_REBUILD_CANDIDATE_INVALID');
  const keys = canonicalKeys(currentIndex.entries, 'TMDB_REBUILD_CANDIDATE_KEYS_INVALID');
  const broadKeys = canonicalKeys(broadEntries, 'TMDB_REBUILD_BROAD_KEYS_INVALID');
  requireCondition(broadKeys.size >= MIN_BROAD_ENTRIES &&
    [...broadKeys].every(key => keys.has(key)), 'TMDB_REBUILD_BROAD_COVERAGE_INVALID');
  requireCondition(Array.isArray(scans), 'TMDB_REBUILD_SCANS_INVALID');
  const scanKeys = new Set();
  for (const scan of scans) {
    requireCondition(typeof scan?.key === 'string' && scan.key.length > 0 && !scanKeys.has(scan.key),
      'TMDB_REBUILD_SCANS_INVALID');
    scanKeys.add(scan.key);
    for (const field of ['pagesExpected', 'pagesFetched', 'rawResults', 'acceptedResults', 'skippedResults']) {
      requireCondition(Number.isInteger(scan[field]) && scan[field] >= 0, 'TMDB_REBUILD_SCAN_COUNTS_INVALID');
    }
    requireCondition(scan.status !== 'complete' || scan.pagesFetched === scan.pagesExpected,
      'TMDB_REBUILD_SCAN_PAGES_INVALID');
  }
  const runReport = buildSearchIndexRunReport({
    previousIndex: reference.searchIndex, currentIndex, broadEntries, scans,
    generatedAt: new Date(now).toISOString(),
  });
  const quality = evaluateSearchIndexRunReport(runReport);
  return {
    kind: 'moviehub-tmdb-rebuild-quality-review',
    version: 1,
    mode: 'offline-candidate-review',
    quality,
    runReport,
    cloudProvenanceVerified: false,
    candidateProvenanceVerified: false,
    executionAuthorized: false,
    publicationAuthorized: false,
  };
}

// Restore through the existing checksum-verified archive path. Stage the old
// index ONLY at the original generator's comparison input, never as current
// public/catalog.json or public/search-index.json. The caller owns the new
// temporary directory on success; no caller-supplied output path is accepted.
export async function prepareTmdbRebuildWorkspace({ archives, now = Date.now() } = {}) {
  const restored = await rehearseFullRebuildRestore({ archives, now });
  try {
    let reference;
    try {
      reference = JSON.parse(await fs.readFile(path.join(restored.root, TMDB_REFERENCE_PATH), 'utf8'));
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('TMDB_REBUILD_HISTORICAL_REFERENCE_MISSING');
      throw error;
    }
    validateTmdbBaselineReference(reference);
    requireCondition(Date.parse(reference.capturedAt) <= Date.parse(archives.tmdb.savedAt) + CLOCK_TOLERANCE_MS,
      'TMDB_REBUILD_REFERENCE_ARCHIVE_TIME_INVALID');
    const baselinePath = path.join(restored.root, 'artifacts/workflow-baseline/search-index.json');
    await fs.mkdir(path.dirname(baselinePath), { recursive: true });
    await fs.writeFile(baselinePath, JSON.stringify(reference.searchIndex) + '\n', { flag: 'wx', mode: 0o600 });
    return { ...restored, baselinePath, reference, executionAuthorized: false, publicationAuthorized: false };
  } catch (error) {
    await fs.rm(restored.root, { recursive: true, force: true });
    throw error;
  }
}

export async function rehearseFullRebuildTmdb({ archives, currentIndex, broadEntries, scans, now = Date.now() }) {
  const restored = await prepareTmdbRebuildWorkspace({ archives, now });
  try {
    const review = reviewRebuiltTmdbSearch({ reference: restored.reference, currentIndex, broadEntries, scans, now });
    return { ...review, restoreReport: restored.report };
  } finally {
    await fs.rm(restored.root, { recursive: true, force: true });
  }
}
