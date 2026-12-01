'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  validateSite, validatePack, inspectHtml, validateLink, validateContent, checkSensitiveText,
} = require('../scripts/validate-site');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const packText = read('packs/youtube-studio.json');
const documentWith = body => '<!doctype html><html><head><title>Test</title></head><body>' + body + '</body></html>';

test('published site and selector pack pass all checks', () => {
  assert.deepEqual(validateSite(root), []);
});

test('every required page has the same six navigation links, marks its current page, and includes a main landmark', () => {
  const pages = ['index', 'support', 'changelog', 'privacy', 'privacy-spotify', 'terms'];
  const labels = ['Home', 'Support', 'Changelog', 'Privacy Policy', 'Spotify Privacy', 'Terms of Service'];
  for (const current of pages) {
    const html = read(current + '.html');
    assert.match(html, /<main>[\s\S]*<\/main>/, current + '.html missing <main> landmark');
    const nav = html.match(/<nav aria-label="Main navigation">([\s\S]*?)<\/nav>/)[1];
    const links = [...nav.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)];
    assert.deepEqual(links.map(m => [m[1], !!m[2], m[3]]),
      pages.map((page, i) => [page + '.html', page === current, labels[i]]));
  }
});

test('link checks resolve paths, queries and encoded fragments relative to the referring page', () => {
  const file = 'guides/start.html';
  const pages = new Map([
    [file, inspectHtml(documentWith('<section id="intro"></section>'))],
    ['support.html', inspectHtml(documentWith('<section id="café"></section>'))],
  ]);
  const files = new Set([...pages.keys(), 'style.css']);
  const check = value => validateLink(file, { name: 'a', value }, files, pages);
  for (const value of ['#intro', '?view=all#intro', '../support.html?from=guide#caf%C3%A9', '../style.css']) {
    assert.equal(check(value), undefined, value);
  }
  assert.match(check('missing.html'), /broken internal link/);
  assert.match(check('#absent'), /missing fragment/);
  assert.match(check('../support.html#intro'), /missing fragment/);
  assert.match(check('../support.html#%xx'), /invalid URL encoding/);
  for (const link of ['http://example.invalid', '//example.invalid', 'javascript:void(0)']) {
    assert.match(check(link), /HTTPS or relative/);
  }
  assert.match(validateLink(file, { name: 'img', value: 'https://example.invalid/pixel' }, files, pages),
    /external resource/);
});

test('HTML inspection checks structure, real attributes and duplicate ids', () => {
  const html = documentWith(`<!-- <a href="missing.html"> --> <img alt="a > b" SRC='image.png'>
    <p id=intro><a href="#intro" title="href='ignored'">Back</a></p>`);
  const result = inspectHtml(html);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.links.map(link => link.value), ['image.png', '#intro']);
  assert.deepEqual([...result.ids], ['intro']);
  for (const body of ['<section><p></section>', '<i id="x"></i><b id="x"></b>', '<SCRIPT defer></SCRIPT>']) {
    assert.ok(inspectHtml(documentWith(body)).errors.length, body);
  }
  assert.ok(inspectHtml('<html></html>').errors.length);
});

test('required policy clauses must appear in the body, outside comments', () => {
  const partialRedaction = 'redaction is partial — it masks UC/vid-prefixed IDs and paired double-quoted spans in the diagnostic snapshot, and masks only paired double-quoted spans in the Results error summary, so unprefixed video IDs may remain';
  for (const [file, clause] of [
    ['privacy.html', 'Content script on extensionpay.com'],
    ['privacy.html', 'if a video title itself contains double quotes, words inside those quotes may remain in the error line'],
    ['privacy.html', partialRedaction],
    ['privacy.html', 'do not transfer user data to third parties (except when you choose to open a pre-filled GitHub issue report as described above)'],
    ['support.html', 'if a video title contains double quotes, words inside those quotes may remain in the error line'],
    ['support.html', partialRedaction],
    ['privacy-spotify.html', 'Last updated: December 1, 2026'],
  ]) {
    const raw = read(file).replace(clause, '<!-- ' + clause + ' -->');
    assert.ok(validateContent(file, inspectHtml(raw)).includes('missing text: ' + clause), `${file}: ${clause}`);
  }
});

test('privacy and support pages reject regression to categorical video-title or video-ID claims and require full caveats', () => {
  for (const file of ['privacy.html', 'support.html']) {
    const html = read(file);
    assert.doesNotMatch(html, /\b(?:no|without)\s+video\s+titles\b/i);
    assert.doesNotMatch(html, /\bstrips\s+video\s+IDs\b/i);
    const regressedTitles = html.replace(
      /words inside those quotes may remain in the error line/,
      'without video titles or channel details',
    );
    assert.ok(validateContent(file, inspectHtml(regressedTitles)).includes('overstated redaction claim: video titles'), file);

    const regressedIds = html.replace(
      /redaction is partial[^)]*?unprefixed video IDs may remain/,
      'strips video IDs and quoted text',
    );
    assert.ok(validateContent(file, inspectHtml(regressedIds)).includes('overstated redaction claim: video IDs'), file);
  }

  const supportWithoutCondition = read('support.html').replace('if a video title contains double quotes, ', '');
  assert.ok(
    validateContent('support.html', inspectHtml(supportWithoutCondition)).includes(
      'missing text: if a video title contains double quotes, words inside those quotes may remain in the error line',
    ),
  );

  const privacy = read('privacy.html');
  const unqualifiedOffDevice = privacy.replace(
    /During ordinary batch processing, this content is processed only in your browser and is never transmitted off your device \(the only user-initiated exception is clicking "Report it to the developer", which sends diagnostic text in a pre-filled GitHub issue URL's <code>body<\/code> parameter as described under <a href="#reporting-problems">Problem reports and screenshots<\/a>\)\./,
    'This content is processed only in your browser and is never transmitted off your device.',
  );
  const offDeviceErrors = validateContent('privacy.html', inspectHtml(unqualifiedOffDevice));
  assert.ok(offDeviceErrors.includes('unqualified off-device claim'));

  const unqualifiedLimitedUse = privacy.replace(
    ' (except when you choose to open a pre-filled GitHub issue report as described above)',
    '',
  );
  assert.ok(
    validateContent('privacy.html', inspectHtml(unqualifiedLimitedUse)).includes(
      'missing text: do not transfer user data to third parties (except when you choose to open a pre-filled GitHub issue report as described above)',
    ),
  );

  const summaryClause = 'during ordinary batch processing happens locally in your browser; if you explicitly click "Report it to the developer", the Extension opens a pre-filled GitHub issue URL carrying diagnostic text in its body parameter';
  const dataCollectionClause = 'separately, if you explicitly click "Report it to the developer", the Extension sends diagnostic text to GitHub in the pre-filled issue URL\'s body parameter';

  const missingSummaryTrigger = privacy.replace(
    'if you explicitly click "Report it to the developer", the Extension opens a pre-filled GitHub issue URL',
    'the Extension opens a pre-filled GitHub issue URL',
  );
  assert.ok(validateContent('privacy.html', inspectHtml(missingSummaryTrigger)).includes('missing text: ' + summaryClause));

  const missingSummaryException = privacy.replace(
    'the Extension opens a pre-filled GitHub issue URL carrying diagnostic text in its <code>body</code> parameter',
    'everything stays local',
  );
  assert.ok(validateContent('privacy.html', inspectHtml(missingSummaryException)).includes('missing text: ' + summaryClause));

  const missingDataCollectionDisclosure = privacy.replace(
    '; separately, if you explicitly click "Report it to the developer", the Extension sends diagnostic text to GitHub in the pre-filled issue URL\'s <code>body</code> parameter as described under <a href="#reporting-problems">Problem reports and screenshots</a>',
    '',
  );
  assert.ok(
    validateContent('privacy.html', inspectHtml(missingDataCollectionDisclosure)).includes('missing text: ' + dataCollectionClause),
  );
});

test('published pack satisfies the schema and byte limit', () => {
  assert.deepEqual(validatePack(packText), []);
  const padded = packText + ' '.repeat(100 * 1024 - Buffer.byteLength(packText));
  assert.deepEqual(validatePack(padded), []);
  assert.match(validatePack(padded + ' ')[0], /100 KB/);
  assert.match(validatePack('"'+ 'é'.repeat(60 * 1024) + '"')[0], /100 KB/);
});

test('pack rejects invalid JSON, unknown fields, invalid metadata and anchor regressions', () => {
  assert.match(validatePack('{')[0], /invalid pack JSON/);
  assert.match(validatePack('[]')[0], /must be an object/);
  const cases = [
    [p => { p.extra = true; }, /unknown pack key/],
    [p => { p.id = 'other'; }, /pack id/],
    [p => { p.version = ''; }, /pack version/],
    [p => { p.anchors = []; }, /anchors must be an object/],
    [p => { p.anchors = {}; }, /at least 37/],
    [p => { delete p.anchors.calendarDay; }, /missing anchor: calendarDay/],
    [p => { delete p.anchors.saveButton; p.anchors.unrelatedAnchor = ['a']; }, /missing anchor: saveButton/],
    [p => { p.anchors['bad-name'] = ['a']; }, /invalid anchor name/],
    [p => { p.anchors.calendarDay = []; }, /non-empty array/],
    [p => { p.anchors.calendarDay = ['']; }, /invalid selector/],
    [p => { p.anchors.calendarDay = [false]; }, /invalid selector/],
    [p => { p.anchors.calendarDay = ['x'.repeat(501)]; }, /invalid selector/],
  ];
  for (const [mutate, expected] of cases) {
    const pack = JSON.parse(packText);
    mutate(pack);
    assert.match(validatePack(JSON.stringify(pack)).join('\n'), expected);
  }
  const pack = JSON.parse(packText);
  pack.anchors.calendarDay = ['x', 'x'.repeat(500)];
  assert.deepEqual(validatePack(JSON.stringify(pack)), []);
});

test('sensitive-text checks detect generated examples without printing their values', () => {
  for (const sample of [
    ['test', 'example.invalid'].join('@'),
    'ghp_' + 'x'.repeat(36),
    '-----BEGIN ' + 'PRIVATE KEY-----',
    'api_key=' + JSON.stringify('x'.repeat(20)),
  ]) {
    const findings = checkSensitiveText(sample);
    assert.ok(findings.length);
    assert.ok(findings.every(message => !message.includes(sample)));
  }
});
