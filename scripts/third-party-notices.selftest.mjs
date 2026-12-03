import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, normalize } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../', import.meta.url));
const viteEntry = new URL('../node_modules/vite/dist/node/index.js', import.meta.url);
const noticesFile = 'THIRD_PARTY_NOTICES.txt';
const header = [
  'Third-party software notices',
  'This file lists the third-party packages bundled into this build and their license texts.',
  'It is generated during the build.',
].join('\n');
const entryRule = '='.repeat(64);
const textRule = '-'.repeat(64);
const noLicense = '(license text not found in package)';
const installedLicense = 'Permission from the installed package.';

function temporaryProject(t) {
  const root = mkdtempSync(join(repo, '.third-party-notices-selftest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function write(root, file, contents) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}

function makeApp(root, main, { name = 'notices-fixture-app', dependencies = {}, files = {} } = {}) {
  write(root, 'package.json', JSON.stringify({ name, private: true, type: 'module', dependencies }));
  write(root, 'index.html', '<!doctype html><script type="module" src="/main.js"></script>\n');
  write(root, 'main.js', main);
  for (const [file, contents] of Object.entries(files)) {
    write(root, file, contents);
  }
}

function makePackage(root, name, {
  version = '1.0.0',
  license = 'MIT',
  licenseFile = 'LICENSE',
  licenseText = installedLicense,
  manifest = true,
  dependencies = {},
  files = {},
} = {}) {
  const dir = join(root, 'node_modules', name);
  if (manifest) {
    const metadata = { name, version, type: 'module', main: './index.js', dependencies };
    if (license !== null) metadata.license = license;
    write(dir, 'package.json', JSON.stringify(metadata));
  }
  write(dir, 'index.js', `export default ${JSON.stringify(`${name}@${version}`)};\n`);
  if (licenseFile !== null) write(dir, licenseFile, licenseText);
  for (const [file, contents] of Object.entries(files)) {
    write(dir, file, contents);
  }
  return dir;
}

function usePackage(specifier) {
  return `import value from ${JSON.stringify(specifier)}; globalThis.fixtureValue = value;\n`;
}

function makeWorkerApp(root) {
  makeApp(root, usePackage('fixture-main') +
    "globalThis.fixtureWorker = new Worker(new URL('./w.js', import.meta.url), {type:'module'});", {
    files: {
      'w.js': "import value from 'fixture-worker'; self.postMessage(value);",
    },
  });
  makePackage(root, 'fixture-main');
  makePackage(root, 'fixture-worker');
}

function makeFallbackApp(root) {
  makeApp(root, usePackage('fixture-fallback'));
  makePackage(root, 'fixture-fallback', { licenseFile: null });
}

function e2e(name, run) {
  test(name, async (t) => {
    const { default: thirdPartyNotices } = await import('./third-party-notices.mjs');
    const { build } = await import(viteEntry.href);
    const root = temporaryProject(t);

    function buildApp({ appRoot = root, options, worker = false } = {}) {
      const plugin = options === undefined ? thirdPartyNotices() : thirdPartyNotices(options);
      return build({
        root: appRoot,
        configFile: false,
        envFile: false,
        logLevel: 'silent',
        plugins: [plugin],
        ...(worker ? { worker: { format: 'es', plugins: () => [plugin] } } : {}),
        build: {
          assetsInlineLimit: 0,
          minify: false,
          outDir: join(root, 'dist'),
        },
      });
    }

    function readNotices(fileName = noticesFile) {
      const bytes = readFileSync(join(root, 'dist', fileName));
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    }

    await run({ root, buildApp, readNotices });
  });
}

function sections(text) {
  return text.split(`\n${entryRule}\n`).slice(1);
}

function headings(text) {
  return sections(text).map((part) => part.split('\n', 1)[0]);
}

function sectionFor(text, heading) {
  const section = sections(text).find((part) => part.startsWith(`${heading}\n`));
  assert.ok(section, `Expected ${heading} in ${JSON.stringify(headings(text))}`);
  return section;
}

function licenseBody(section) {
  const marker = `\n${textRule}\n`;
  const start = section.indexOf(marker);
  assert.notEqual(start, -1, 'Expected a separator before the license body');
  return section.slice(start + marker.length);
}

function assertHeaderOnly(text) {
  assert.equal(text.endsWith('\n') ? text.slice(0, -1) : text, header);
}

const pathFixture = join(repo, 'fixtures');

const packageIdCases = [
  ['unscoped_package', join(pathFixture, 'node_modules', 'widget', 'src', 'x.js'), 'widget',
    join(pathFixture, 'node_modules', 'widget')],
  ['scoped_package', join(pathFixture, 'node_modules', '@scope', 'widget', 'x.js'), '@scope/widget',
    join(pathFixture, 'node_modules', '@scope', 'widget')],
  ['last_node_modules_wins', join(pathFixture, 'node_modules', 'a', 'node_modules', 'b', 'x.js'), 'b',
    join(pathFixture, 'node_modules', 'a', 'node_modules', 'b')],
  ['nested_scoped_package', join(pathFixture, 'node_modules', 'a', 'node_modules', '@scope', 'b', 'x.js'),
    '@scope/b', join(pathFixture, 'node_modules', 'a', 'node_modules', '@scope', 'b')],
  ['null_byte_prefix', `\0${join(pathFixture, 'node_modules', 'widget', 'x.js')}`, 'widget',
    join(pathFixture, 'node_modules', 'widget')],
  ['commonjs_proxy_suffix', `${join(pathFixture, 'node_modules', 'widget', 'x.js')}?commonjs-proxy`,
    'widget', join(pathFixture, 'node_modules', 'widget')],
  ['node_modules_in_query_is_ignored',
    `${join(pathFixture, 'node_modules', 'widget', 'x.js')}?source=/tmp/node_modules/decoy/x.js`,
    'widget', join(pathFixture, 'node_modules', 'widget')],
  ['windows_separators', join(pathFixture, 'node_modules', '@scope', 'widget', 'x.js').replaceAll('/', '\\'),
    '@scope/widget', join(pathFixture, 'node_modules', '@scope', 'widget')],
];

for (const [label, id, name, dir] of packageIdCases) {
  test(`unit_packageFromId_${label}`, async () => {
    const { packageFromId } = await import('./third-party-notices.mjs');
    const actual = packageFromId(id);
    assert.ok(actual, `Expected a package for ${JSON.stringify(id)}`);
    assert.equal(actual.name, name);
    assert.equal(normalize(actual.dir), dir);
  });
}

test('unit_packageFromId_project_source_returns_null', async () => {
  const { packageFromId } = await import('./third-party-notices.mjs');
  assert.equal(packageFromId(join(pathFixture, 'src', 'main.js')), null);
});

test('unit_packageFromId_node_modules_must_be_a_full_segment', async () => {
  const { packageFromId } = await import('./third-party-notices.mjs');
  assert.equal(packageFromId(join(pathFixture, 'my_node_modules', 'widget', 'x.js')), null);
});

test('unit_collectPackages_returns_a_map', async (t) => {
  const { collectPackages } = await import('./third-party-notices.mjs');
  const dir = makePackage(temporaryProject(t), 'fixture-map');
  const result = collectPackages([join(dir, 'index.js')]);
  assert.ok(result instanceof Map);
  assert.equal(result.size, 1);
});

test('unit_collectPackages_ignores_project_source', async () => {
  const { collectPackages } = await import('./third-party-notices.mjs');
  assert.equal(collectPackages([join(pathFixture, 'src', 'main.js')]).size, 0);
});

test('unit_collectPackages_groups_multiple_ids_from_one_installation', async (t) => {
  const { collectPackages } = await import('./third-party-notices.mjs');
  const dir = makePackage(temporaryProject(t), 'fixture-group', {
    files: { 'other.js': 'export const other = true;' },
  });
  const id = join(dir, 'index.js');
  assert.equal(collectPackages([id, join(dir, 'other.js'), `\0${id}?commonjs-proxy`]).size, 1);
});

test('unit_collectPackages_keeps_two_installed_versions', async (t) => {
  const { collectPackages } = await import('./third-party-notices.mjs');
  const root = temporaryProject(t);
  const outer = makePackage(root, 'fixture-versioned');
  const parent = makePackage(root, 'fixture-parent');
  const inner = makePackage(parent, 'fixture-versioned', { version: '2.0.0' });
  assert.equal(collectPackages([join(outer, 'index.js'), join(inner, 'index.js')]).size, 2);
});

test('unit_renderNotices_empty_entries_renders_three_header_lines', async () => {
  const { renderNotices } = await import('./third-party-notices.mjs');
  assertHeaderOnly(renderNotices([]));
});

e2e('e2e_unimported_declared_dependency_is_omitted', async ({ root, buildApp, readNotices }) => {
  makeApp(root, usePackage('fixture-used'), {
    dependencies: { 'fixture-unused': '1.0.0', 'fixture-used': '1.0.0' },
  });
  makePackage(root, 'fixture-unused');
  makePackage(root, 'fixture-used');

  await buildApp();
  assert.deepEqual(headings(readNotices()), ['fixture-used@1.0.0']);
});

e2e('e2e_transitive_package_absent_from_app_dependencies_is_listed', async ({
  root, buildApp, readNotices,
}) => {
  makeApp(root, usePackage('fixture-parent'), { dependencies: { 'fixture-parent': '1.0.0' } });
  const parent = makePackage(root, 'fixture-parent', {
    dependencies: { 'fixture-child': '1.0.0' },
    files: {
      'index.js': "import child from 'fixture-child'; export default 'parent:' + child;",
    },
  });
  makePackage(parent, 'fixture-child');

  await buildApp();
  sectionFor(readNotices(), 'fixture-child@1.0.0');
});

e2e('e2e_worker_only_package_is_listed', async ({ root, buildApp, readNotices }) => {
  makeWorkerApp(root);

  await buildApp({ worker: true });
  sectionFor(readNotices(), 'fixture-worker@1.0.0');
});

e2e('e2e_worker_and_main_packages_share_one_notice', async ({ root, buildApp, readNotices }) => {
  makeWorkerApp(root);

  await buildApp({ worker: true });
  assert.deepEqual(headings(readNotices()), ['fixture-main@1.0.0', 'fixture-worker@1.0.0']);
});

e2e('e2e_worker_and_main_emit_one_notice_at_output_root', async ({ root, buildApp }) => {
  makeWorkerApp(root);

  await buildApp({ worker: true });
  const outDir = join(root, 'dist');
  const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name));
  const notices = files.filter((file) => basename(file) === noticesFile ||
    readFileSync(file, 'utf8').startsWith(header));
  assert.deepEqual(notices, [join(outDir, noticesFile)]);
});

e2e('e2e_dynamic_import_only_package_is_listed', async ({ root, buildApp, readNotices }) => {
  makeApp(root, "globalThis.loadFixture = () => import('./lazy.js');", {
    files: { 'lazy.js': "export { default } from 'fixture-lazy';" },
  });
  makePackage(root, 'fixture-lazy');

  await buildApp();
  sectionFor(readNotices(), 'fixture-lazy@1.0.0');
});

e2e('e2e_css_url_woff2_package_is_listed', async ({ root, buildApp, readNotices }) => {
  makeApp(root, "import 'fixture-theme/theme.css';");
  makePackage(root, 'fixture-theme', {
    files: {
      'theme.css': [
        "@font-face { font-family: Fixture; src: url('../fixture-font/font.woff2') format('woff2'); }",
        'body { font-family: Fixture, sans-serif; }',
      ].join('\n'),
    },
  });
  makePackage(root, 'fixture-font', {
    files: { 'font.woff2': Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0x01, 0x02, 0x03, 0x04) },
  });

  await buildApp();
  sectionFor(readNotices(), 'fixture-font@1.0.0');
});

for (const [label, licenseFile] of [
  ['LICENSE', 'LICENSE'],
  ['LICENSE_md', 'LICENSE.md'],
  ['LICENSE_txt', 'LICENSE.txt'],
  ['lowercase_license', 'license'],
  ['mixed_case_LICENCE', 'LiCeNcE.markdown'],
  ['mixed_case_COPYING', 'cOpYiNg.LESSER'],
]) {
  e2e(`e2e_finds_${label}_as_the_only_license_file`, async ({ root, buildApp, readNotices }) => {
    makeApp(root, usePackage('fixture-licensed'));
    makePackage(root, 'fixture-licensed', { licenseFile });

    await buildApp();
    const section = sectionFor(readNotices(), 'fixture-licensed@1.0.0');
    assert.ok(section.split('\n').includes(`License text source: ${licenseFile}`));
    assert.equal(licenseBody(section).split('\n', 1)[0], installedLicense);
  });
}

for (const [label, noticeFile] of [
  ['NOTICE', 'NOTICE'],
  ['mixed_case_NOTICE_txt', 'nOtIcE.txt'],
]) {
  e2e(`e2e_copies_Apache_${label}`, async ({ root, buildApp, readNotices }) => {
    const original = '\n  Avis d’attribution\n著作権表示\t ';
    makeApp(root, usePackage('fixture-apache'));
    makePackage(root, 'fixture-apache', { license: 'Apache-2.0', files: { [noticeFile]: original } });

    await buildApp();
    const section = sectionFor(readNotices(), 'fixture-apache@1.0.0');
    const marker = `\n${textRule}\nNOTICE:\n`;
    const start = section.indexOf(marker);
    assert.notEqual(start, -1, 'Expected the NOTICE heading after the license body');
    const copied = section.slice(start + marker.length);
    assert.equal(copied.endsWith('\n') ? copied.slice(0, -1) : copied, original);
  });
}

e2e('e2e_package_without_NOTICE_has_no_NOTICE_heading', async ({ root, buildApp, readNotices }) => {
  makeApp(root, usePackage('fixture-no-notice'));
  makePackage(root, 'fixture-no-notice');

  await buildApp();
  const section = sectionFor(readNotices(), 'fixture-no-notice@1.0.0');
  assert.ok(!section.split('\n').includes('NOTICE:'));
});

e2e('e2e_license_original_retains_unicode_and_whitespace', async ({ root, buildApp, readNotices }) => {
  const original = '\n  Autorisé — 許諾\n\nA line with trailing spaces  \n\tIndented final line\t ';
  makeApp(root, usePackage('fixture-verbatim'));
  makePackage(root, 'fixture-verbatim', {
    licenseText: original,
    files: { NOTICE: 'Retained notice.' },
  });

  await buildApp();
  const section = sectionFor(readNotices(), 'fixture-verbatim@1.0.0');
  const copied = licenseBody(section).split(`\n${textRule}\nNOTICE:\n`, 1)[0];
  assert.equal(copied, original);
});

e2e('e2e_license_original_retains_final_blank_lines', async ({ root, buildApp, readNotices }) => {
  const original = 'Permission with final blank lines.\n\n\n';
  makeApp(root, usePackage('fixture-final-lines'));
  makePackage(root, 'fixture-final-lines', { licenseText: original, files: { NOTICE: 'Attribution.' } });

  await buildApp();
  const body = licenseBody(sectionFor(readNotices(), 'fixture-final-lines@1.0.0'));
  assert.equal(body.slice(0, original.length), original);
  const afterOriginal = body.slice(original.length);
  const noticeStart = `${textRule}\nNOTICE:\n`;
  assert.ok(afterOriginal.startsWith(noticeStart) || afterOriginal.startsWith(`\n${noticeStart}`));
});

e2e('e2e_licenseFiles_fallback_copies_original_and_relative_source', async ({
  root, buildApp, readNotices,
}) => {
  const relativePath = 'legal/upstream.txt';
  const original = 'Upstream permission — 許諾  \nSecond line.';
  makeFallbackApp(root);
  write(root, relativePath, original);
  await buildApp({ options: { licenseFiles: { 'fixture-fallback': relativePath } } });

  const section = sectionFor(readNotices(), 'fixture-fallback@1.0.0');
  assert.ok(section.split('\n').includes(`License text source: ${relativePath}`));
  assert.deepEqual(licenseBody(section).split('\n').slice(0, 2), original.split('\n'));
});

e2e('e2e_no_license_and_no_fallback_uses_placeholder', async ({ root, buildApp, readNotices }) => {
  makeFallbackApp(root);

  await buildApp();
  const body = licenseBody(sectionFor(readNotices(), 'fixture-fallback@1.0.0'));
  const lines = body.split('\n').filter((line) => line !== '' && line !== textRule);
  assert.deepEqual(lines, [noLicense]);
});

e2e('e2e_installed_license_takes_precedence_over_licenseFiles', async ({
  root, buildApp, readNotices,
}) => {
  const name = 'fixture-installed';
  const relativePath = 'legal/upstream.txt';
  makeApp(root, usePackage(name));
  makePackage(root, name);
  write(root, relativePath, 'Permission from the fallback file.');

  await buildApp({ options: { licenseFiles: { [name]: relativePath } } });
  assert.equal(licenseBody(sectionFor(readNotices(), `${name}@1.0.0`)).split('\n', 1)[0], installedLicense);
});

e2e('e2e_explicit_root_resolves_the_licenseFiles_path', async ({ root, buildApp, readNotices }) => {
  const appRoot = join(root, 'app');
  const relativePath = 'legal/upstream.txt';
  const original = 'Permission from the explicit root.';
  makeFallbackApp(appRoot);
  write(root, relativePath, original);
  write(appRoot, relativePath, 'Permission from the Vite config root.');
  await buildApp({ appRoot, options: { root, licenseFiles: { 'fixture-fallback': relativePath } } });

  assert.equal(licenseBody(sectionFor(readNotices(), 'fixture-fallback@1.0.0')).split('\n', 1)[0], original);
});

e2e('e2e_missing_configured_license_file_fails_the_build', async ({ root, buildApp }) => {
  makeFallbackApp(root);

  await assert.rejects(
    () => buildApp({ options: { licenseFiles: { 'fixture-fallback': 'legal/missing.txt' } } }),
    Error,
  );
});

e2e('e2e_two_nested_versions_of_one_package_get_separate_ordered_entries', async ({
  root, buildApp, readNotices,
}) => {
  makeApp(root, [
    "import inner from 'fixture-parent';",
    "import outer from 'fixture-versioned';",
    'globalThis.fixtureVersions = [inner, outer];',
  ].join('\n'));
  const parent = makePackage(root, 'fixture-parent', {
    files: { 'index.js': "export { default } from 'fixture-versioned';" },
  });
  makePackage(parent, 'fixture-versioned', { version: '2.0.0', licenseText: 'Terms for version two.' });
  makePackage(root, 'fixture-versioned', { version: '1.0.0', licenseText: 'Terms for version one.' });

  await buildApp();
  const text = readNotices();
  assert.deepEqual(headings(text).filter((name) => name.startsWith('fixture-versioned@')), [
    'fixture-versioned@1.0.0',
    'fixture-versioned@2.0.0',
  ]);
  assert.equal(licenseBody(sectionFor(text, 'fixture-versioned@1.0.0')).split('\n', 1)[0], 'Terms for version one.');
  assert.equal(licenseBody(sectionFor(text, 'fixture-versioned@2.0.0')).split('\n', 1)[0], 'Terms for version two.');
});

e2e('e2e_entries_are_sorted_by_package_name', async ({ root, buildApp, readNotices }) => {
  makeApp(root, [
    "import zinc from 'fixture-zinc';",
    "import middle from 'fixture-middle';",
    "import amber from 'fixture-amber';",
    'globalThis.fixtureOrder = [zinc, middle, amber];',
  ].join('\n'));
  for (const name of ['fixture-zinc', 'fixture-middle', 'fixture-amber']) {
    makePackage(root, name);
  }

  await buildApp();
  assert.deepEqual(headings(readNotices()), ['fixture-amber@1.0.0', 'fixture-middle@1.0.0', 'fixture-zinc@1.0.0']);
});

e2e('e2e_package_named_like_the_root_project_is_omitted', async ({ root, buildApp, readNotices }) => {
  const name = 'fixture-own-name';
  makeApp(root, [
    `import own from './node_modules/${name}/index.js';`,
    "import other from 'fixture-other';",
    'globalThis.fixtureNames = [own, other];',
  ].join('\n'), { name });
  makePackage(root, name);
  makePackage(root, 'fixture-other');

  await buildApp();
  assert.deepEqual(headings(readNotices()), ['fixture-other@1.0.0']);
});

e2e('e2e_zero_packages_emits_only_the_three_header_lines', async ({ root, buildApp, readNotices }) => {
  makeApp(root, 'globalThis.fixtureFirstParty = true;');

  await buildApp();
  assertHeaderOnly(readNotices());
});

e2e('e2e_custom_fileName_is_an_emitted_asset_at_output_root', async ({ root, buildApp, readNotices }) => {
  const fileName = 'custom-notices.txt';
  makeApp(root, 'globalThis.fixtureFirstParty = true;');

  const result = await buildApp({ options: { fileName } });
  const outputs = Array.isArray(result) ? result : [result];
  const noticeAssets = outputs.flatMap(({ output }) => output)
    .filter((item) => item.type === 'asset' && [fileName, noticesFile].includes(item.fileName));
  assert.deepEqual(noticeAssets.map((item) => item.fileName), [fileName]);
  const files = readdirSync(join(root, 'dist'), { recursive: true });
  assert.deepEqual(files.filter((file) => [fileName, noticesFile].includes(basename(file))), [fileName]);
  assertHeaderOnly(readNotices(fileName));
});

e2e('e2e_entry_layout_is_utf8_plain_text_with_lf', async ({ root, buildApp, readNotices }) => {
  makeApp(root, usePackage('@fixture/layout'));
  makePackage(root, '@fixture/layout', {
    version: '3.2.1',
    license: 'Apache-2.0',
    licenseText: 'Permission — 許諾',
    files: { NOTICE: 'Attribution — 表示' },
  });

  await buildApp();
  const expected = [
    header,
    '',
    entryRule,
    '@fixture/layout@3.2.1',
    'License: Apache-2.0',
    'License text source: LICENSE',
    textRule,
    'Permission — 許諾',
    textRule,
    'NOTICE:',
    'Attribution — 表示',
  ].join('\n');
  const text = readNotices();
  assert.equal(text.endsWith('\n') ? text.slice(0, -1) : text, expected);
});

e2e('e2e_missing_license_field_uses_UNKNOWN', async ({ root, buildApp, readNotices }) => {
  makeApp(root, usePackage('fixture-no-license-field'));
  makePackage(root, 'fixture-no-license-field', { license: null });

  await buildApp();
  const section = sectionFor(readNotices(), 'fixture-no-license-field@1.0.0');
  assert.ok(section.split('\n').includes('License: UNKNOWN'));
});

e2e('e2e_missing_package_json_keeps_the_id_name_and_unknown_version', async ({
  root, buildApp, readNotices,
}) => {
  makeApp(root, usePackage('./node_modules/fixture-no-manifest/index.js'));
  makePackage(root, 'fixture-no-manifest', { manifest: false });

  await buildApp();
  sectionFor(readNotices(), 'fixture-no-manifest@unknown');
});

function seededRandom(seed) {
  let state = seed >>> 0;
  return (max) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 0x100000000) * max);
  };
}

function decorateId(id, random) {
  const separators = random(2) ? id.replaceAll('\\', '/') : id.replaceAll('/', '\\');
  const prefix = random(2) ? '\0' : '';
  const suffix = ['', '?commonjs-proxy', '?raw', '?worker&url'][random(4)];
  return prefix + separators + suffix;
}

test('prop_packageFromId_uses_the_last_package_in_256_seeded_ids', async () => {
  const { packageFromId } = await import('./third-party-notices.mjs');
  const random = seededRandom(0x206a0f7);

  for (let i = 0; i < 256; i++) {
    let parent = pathFixture;
    const depth = random(4);
    for (let level = 0; level < depth; level++) {
      parent = join(parent, 'node_modules', `parent-${random(10_000)}`);
    }
    const leaf = `pkg-${i}-${random(10_000)}`;
    const name = random(2) ? `@scope-${random(100)}/${leaf}` : leaf;
    const file = `file-${random(100)}.js`;
    const id = decorateId(join(parent, 'node_modules', name, 'src', file), random);
    assert.equal(packageFromId(id)?.name, name, JSON.stringify(id));
  }
});

test('prop_packageFromId_returns_null_for_256_seeded_non_package_ids', async () => {
  const { packageFromId } = await import('./third-party-notices.mjs');
  const random = seededRandom(0x206b091);

  for (let i = 0; i < 256; i++) {
    const directory = ['src', 'assets', 'node_module', 'node-modules'][random(4)];
    const file = `file-${i}-${random(10_000)}.js`;
    const id = decorateId(join(pathFixture, directory, `sub-${random(100)}`, file), random);
    assert.equal(packageFromId(id), null, JSON.stringify(id));
  }
});
