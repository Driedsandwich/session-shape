import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const header = [
  'Third-party software notices',
  'This file lists the third-party packages bundled into this build and their license texts.',
  'It is generated during the build.',
].join('\n');
const entryRule = '='.repeat(64);
const textRule = '-'.repeat(64);
const licensePattern = /^(?:licen[cs]e|copying)/i;
const noticePattern = /^notice/i;

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function packageFromId(id) {
  if (typeof id !== 'string') return null;
  let source = id.replace(/^\0+/, '').split('?', 1)[0].replaceAll('\\', '/');
  if (!source.startsWith('/')) source = resolve(source);
  const marker = '/node_modules/';
  if (!source.includes(marker)) return null;
  const start = source.lastIndexOf(marker) + marker.length;
  const rest = source.slice(start);
  const segments = rest.split('/');
  if (!segments[0]) return null;
  const packageSegments = segments[0].startsWith('@')
    ? segments.slice(0, 2)
    : segments.slice(0, 1);
  if (packageSegments.some((segment) => !segment || segment === '.' || segment === '..')) return null;
  const name = packageSegments.join('/');
  const dir = resolve(source.slice(0, start), ...packageSegments);
  return { name, dir };
}

function collectPackages(ids) {
  const packages = new Map();
  for (const id of ids) {
    const found = packageFromId(id);
    if (!found) continue;
    const key = found.dir;
    if (packages.has(key)) continue;

    const metadata = readJson(join(found.dir, 'package.json'));
    let fileNames = [];
    try {
      fileNames = readdirSync(found.dir, { withFileTypes: true })
        .filter((file) => file.isFile())
        .map((file) => file.name);
    } catch {
      // A virtual or partially installed package still gets a notice entry.
    }
    const licenseName = fileNames.filter((file) => licensePattern.test(file)).sort((a, b) => a.localeCompare(b))[0];
    const noticeName = fileNames.filter((file) => noticePattern.test(file)).sort((a, b) => a.localeCompare(b))[0];
    let licenseText;
    let noticeText;
    try {
      if (licenseName) licenseText = readFileSync(join(found.dir, licenseName), 'utf8');
      if (noticeName) noticeText = readFileSync(join(found.dir, noticeName), 'utf8');
    } catch {
      // Ignore unreadable package texts just as absent texts.
      licenseText = undefined;
      noticeText = undefined;
    }
    packages.set(key, {
      ...found,
      version: typeof metadata?.version === 'string' ? metadata.version : 'unknown',
      license: typeof metadata?.license === 'string' && metadata.license ? metadata.license : 'UNKNOWN',
      licenseFile: licenseText === undefined ? undefined : licenseName,
      licenseText,
      noticeFile: noticeText === undefined ? undefined : noticeName,
      noticeText,
    });
  }
  return packages;
}

function renderNotices(entries) {
  const values = entries instanceof Map ? [...entries.values()] : [...entries];
  values.sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const sections = values.map((entry) => {
    const lines = [
      entryRule,
      `${entry.name}@${entry.version}`,
      `License: ${entry.license ?? 'UNKNOWN'}`,
      `License text source: ${entry.licenseFile ?? '(license text not found in package)'}`,
      textRule,
      entry.licenseText ?? '(license text not found in package)',
    ];
    if (entry.noticeText !== undefined) {
      lines.push(textRule, 'NOTICE:', entry.noticeText);
    }
    return lines.join('\n');
  });
  return sections.length ? `${header}\n\n${sections.join('\n')}\n` : `${header}\n`;
}

function thirdPartyNotices(options = {}) {
  const fileName = options.fileName ?? 'THIRD_PARTY_NOTICES.txt';
  const licenseFiles = options.licenseFiles ?? {};
  const sharedPackages = new Map();
  let projectRoot = options.root;
  let ownName;
  let emitted = false;

  return {
    name: 'third-party-notices',
    configResolved(config) {
      if (!projectRoot) projectRoot = config.root;
      ownName ??= readJson(join(projectRoot, 'package.json'))?.name;
    },
    buildStart() {
      // A reused plugin instance (watch mode) starts each main build fresh.
      // Worker builds run inside a main build and must keep what it collected.
      if (this.meta?.rollupVersion && this.environment?.config?.isWorker) return;
      sharedPackages.clear();
      emitted = false;
    },
    generateBundle(_outputOptions, bundle) {
      const ids = [];
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') ids.push(...Object.keys(output.modules ?? {}));
        else if (output.type === 'asset') {
          ids.push(...(output.originalFileNames ?? []));
          if (output.originalFileName) ids.push(output.originalFileName);
        }
      }
      const anchoredIds = ids.map((id) => {
        const normalized = String(id).replace(/^\0+/, '').replaceAll('\\', '/');
        return normalized.startsWith('node_modules/') ? resolve(projectRoot, normalized) : id;
      });
      for (const [key, entry] of collectPackages(anchoredIds)) sharedPackages.set(key, entry);

      if (this.meta?.rollupVersion && this.environment?.config?.isWorker) return;
      if (emitted) return;
      emitted = true;

      const entries = [...sharedPackages.values()].filter((entry) => !ownName || entry.name !== ownName);
      for (const entry of entries) {
        if (entry.licenseText !== undefined) continue;
        const fallback = licenseFiles[entry.name];
        if (fallback === undefined) continue;
        const source = String(fallback);
        try {
          entry.licenseText = readFileSync(resolve(projectRoot, source), 'utf8');
          entry.licenseFile = source;
        } catch {
          this.error(`Configured license file for ${entry.name} could not be read: ${source}`);
        }
      }
      this.emitFile({ type: 'asset', fileName, source: renderNotices(entries) });
    },
  };
}

export { packageFromId, collectPackages, renderNotices };
export default thirdPartyNotices;
