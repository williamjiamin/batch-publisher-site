'use strict';

const fs = require('node:fs');
const path = require('node:path');

const packFile = 'packs/youtube-studio.json';
const requiredFiles = [
  'index.html', 'support.html', 'changelog.html', 'privacy.html',
  'privacy-spotify.html', 'terms.html', 'style.css', packFile,
];
const packKeys = new Set(['id', 'version', 'verified', 'origins', 'anchors', 'preflight']);
const requiredAnchors = [
  'draftRow', 'videoTitle', 'rowThumbImg', 'visibilityCell', 'rowDescription', 'editButton',
  'uploadModal', 'madeForKidsGroup', 'madeForKidsRadios', 'stepper3', 'visibilitySelect',
  'privacyGroup', 'saveButton', 'videoSaveButton', 'videoVisibilityPanel', 'calendarMonth',
  'calendarMonthLabel', 'calendarDay', 'closeButton', 'titleInput', 'descInput',
  'datePickerTrigger', 'dateTextInput', 'timeInput', 'scheduleSection', 'scrollableCalendar',
  'notifyCheckbox', 'nextButton', 'successDialog', 'anyDialog', 'nextPageButton',
  'pageDescription', 'playlistRow', 'menuButton', 'menuList', 'thumbnail', 'channelName',
];
const voidElements = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));

function validatePack(raw) {
  if (Buffer.byteLength(raw) > 100 * 1024) return ['pack exceeds 100 KB'];
  let pack;
  try {
    pack = JSON.parse(raw);
  } catch {
    return ['invalid pack JSON'];
  }
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!object(pack)) return ['pack must be an object'];

  const errors = [];
  for (const key of Object.keys(pack)) {
    if (!packKeys.has(key)) errors.push(`unknown pack key: ${key}`);
  }
  if (pack.id !== 'youtube-studio') errors.push('expected pack id youtube-studio');
  if (typeof pack.version !== 'string' || !pack.version.trim()) errors.push('missing pack version');
  if (!object(pack.anchors)) return [...errors, 'anchors must be an object'];
  if (Object.keys(pack.anchors).length < 37) errors.push('expected at least 37 anchors');
  for (const key of requiredAnchors) {
    if (!Object.hasOwn(pack.anchors, key)) errors.push(`missing anchor: ${key}`);
  }
  for (const [name, selectors] of Object.entries(pack.anchors)) {
    if (!/^[A-Za-z0-9_]+$/.test(name)) errors.push(`invalid anchor name: ${name}`);
    if (!Array.isArray(selectors) || !selectors.length) {
      errors.push(`anchor ${name} needs a non-empty array`);
    } else if (selectors.some(s => typeof s !== 'string' || !s.trim() || s.length > 500)) {
      errors.push(`invalid selector in anchor ${name}`);
    }
  }
  return errors;
}

function decodeEntities(value) {
  const named = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', colon: ':', sol: '/' };
  return value.replace(/&(amp|quot|apos|lt|gt|colon|sol|#\d+|#x[\da-f]+);/gi, (_, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()];
    const number = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return number > 0 && number <= 0x10ffff ? String.fromCodePoint(number) : '\uFFFD';
  });
}

// The site uses explicit end tags. Walk them once to check nesting and collect
// actual attributes, ignoring comments and quoted text that resembles markup.
function inspectHtml(html) {
  const errors = [];
  const ids = new Set();
  const links = [];
  const stack = [];
  const elements = [];
  const visible = [];
  const tokens = /<!--[^]*?-->|<!doctype\s+html\s*>|<\/?[a-z][\w:-]*(?:[^"'<>]|"[^"]*"|'[^']*')*>|[^<]+/giy;
  let offset = 0;
  let token;
  while ((token = tokens.exec(html))) {
    offset = tokens.lastIndex;
    const part = token[0];
    if (part.startsWith('<!--')) continue;
    if (part[0] !== '<') {
      if (part.trim() && !stack.length) errors.push('text outside document');
      if (stack.includes('body')) visible.push(decodeEntities(part));
      continue;
    }
    if (part.startsWith('<!')) {
      elements.push('doctype');
      continue;
    }
    const [, closing, tagName] = /^<(\/?)([\w:-]+)/.exec(part);
    const name = tagName.toLowerCase();
    if (closing) {
      if (!/^<\/[\w:-]+\s*>$/.test(part) || stack.pop() !== name) errors.push(`unexpected closing tag: ${name}`);
      continue;
    }
    elements.push(name);
    const parent = stack.at(-1);
    if ((!parent && name !== 'html') || (parent === 'html' && !['head', 'body'].includes(name))
        || (['head', 'body'].includes(name) && parent !== 'html')
        || (name === 'html' && parent) || (name === 'title' && parent !== 'head')) {
      errors.push(`misplaced element: ${name}`);
    }
    if (name === 'script' || name === 'base') errors.push(`unsupported element: ${name}`);
    const attributes = /\s+([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gy;
    attributes.lastIndex = 1 + tagName.length;
    let end = attributes.lastIndex;
    const seen = new Set();
    let attribute;
    while ((attribute = attributes.exec(part))) {
      end = attributes.lastIndex;
      const key = attribute[1].toLowerCase();
      const value = decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? '');
      if (seen.has(key)) errors.push(`duplicate attribute: ${key}`);
      seen.add(key);
      if (key === 'id') {
        if (!value || /\s/.test(value) || ids.has(value)) errors.push(`invalid or duplicate id: ${value}`);
        ids.add(value);
      }
      if (key === 'href' || key === 'src') links.push({ name, value });
      if (key.startsWith('on')) errors.push(`inline event handler: ${key}`);
    }
    if (!/^\s*\/?\s*>$/.test(part.slice(end))) errors.push(`malformed attributes on ${name}`);
    if (!voidElements.has(name)) stack.push(name);
  }
  if (offset !== html.length) errors.push('malformed HTML');
  if (stack.length) errors.push(`unclosed element: ${stack.at(-1)}`);
  const skeleton = elements.filter(tag => ['doctype', 'html', 'head', 'title', 'body'].includes(tag));
  if (skeleton.join(' ') !== 'doctype html head title body' || elements[0] !== 'doctype') {
    errors.push('expected doctype, html, head, title, and body in document order');
  }
  return { errors, ids, links, text: visible.join(' ').replace(/\s+/g, ' ') };
}

function validateContent(file, page) {
  const date = 'Last updated: December 1, 2026';
  const partialRedaction = 'redaction is partial — it masks UC/vid-prefixed IDs and paired double-quoted spans in the diagnostic snapshot, and masks only paired double-quoted spans in the Results error summary, so unprefixed video IDs may remain';
  const clauses = {
    'privacy.html': [
      date,
      'during ordinary batch processing happens locally in your browser; if you explicitly click "Report it to the developer", the Extension opens a pre-filled GitHub issue URL carrying diagnostic text in its body parameter, where identifying text from a video title or an unprefixed video ID can survive partial redaction',
      'Aside from any such user-initiated diagnostic draft and that startup HTTP request metadata, the only personal data involved is the email address you provide to our payment processor if you choose to buy the optional Pro upgrade.',
      'The only default outbound request is fetching a static JSON selector configuration file on startup (see Automatic reliability updates',
      'which sends no YouTube account or video data, though standard HTTP request metadata such as your IP address and User-Agent is sent to the static hosting server (GitHub Pages)',
      'separately, if you explicitly click "Report it to the developer", the Extension sends diagnostic text to GitHub in the pre-filled issue URL\'s body parameter',
      'on startup and at most once every 6 hours',
      'sends no YouTube account or video data (like any web request, the static hosting server — GitHub Pages — receives standard HTTP request metadata such as your IP address and User-Agent); it only downloads updated selectors and can be disabled at any time in the Extension\'s options.',
      'During ordinary batch processing, this content is processed only in your browser and is never transmitted off your device (the only user-initiated exception is clicking "Report it to the developer"',
      'Problem reports and screenshots (only when you ask)',
      partialRedaction,
      'if a video title itself contains double quotes, words inside those quotes may remain in the error line',
      'Limited Use',
      'do not transfer user data to third parties (except when you choose to open a pre-filled GitHub issue report as described above)',
      'Content script on extensionpay.com',
      'body parameter',
    ],
    'privacy-spotify.html': [date, 'Limited Use', 'Spotify Podcast Batch Publisher', 'Content script on extensionpay.com'],
    'support.html': [
      partialRedaction,
      'if a video title contains double quotes, words inside those quotes may remain in the error line',
      'body parameter',
    ],
    'changelog.html': Array.from({ length: 6 }, (_, i) => 'v1.5.' + i),
  };
  const errors = (clauses[file] || []).filter(text => !page.text.includes(text)).map(text => `missing text: ${text}`);
  if (/\b(?:no|without)\s+video\s+titles\b/i.test(page.text)) {
    errors.push('overstated redaction claim: video titles');
  }
  if (/\bstrips\s+video\s+IDs\b/i.test(page.text)) {
    errors.push('overstated redaction claim: video IDs');
  }
  if (file === 'privacy.html' && /\bis never transmitted off your device\s*\./i.test(page.text)) {
    errors.push('unqualified off-device claim');
  }
  if (file === 'privacy.html' && /(?:^|[.!?]\s+)The only personal data involved is the email address\b/.test(page.text)) {
    errors.push('unqualified personal-data summary claim');
  }
  if (file === 'privacy.html' && /\bby default transmits nothing\b/i.test(page.text)) {
    errors.push('overstated default-transmission claim');
  }
  if (file === 'privacy.html' && /\btwo strictly optional\b/i.test(page.text)) {
    errors.push('inaccurate optional-reliability claim');
  }
  if (file === 'privacy.html' && /\bsends no personal data\b/i.test(page.text)) {
    errors.push('overstated no-personal-data reliability claim');
  }
  if (file === 'support.html') {
    for (const id of ['interval-scheduling', 'playlist-sorter', 'reporting']) {
      if (!page.ids.has(id)) errors.push(`missing section: ${id}`);
    }
  }
  return errors;
}

function validateLink(file, { name, value }, files, pages) {
  const link = value.trim();
  if (!link || /[\\\u0000-\u001f]/.test(link)) return 'empty or malformed link';
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(link)) {
    if (!/^https:\/\//i.test(link) || !URL.canParse(link)) return 'expected an HTTPS or relative link';
    if (name !== 'a') return 'external resource dependency';
    return;
  }
  let pathname, fragment;
  try {
    const [location, hash = ''] = link.split(/#(.*)/s);
    pathname = decodeURIComponent(location.split('?')[0]);
    fragment = decodeURIComponent(hash);
  } catch {
    return 'invalid URL encoding';
  }
  const target = pathname.startsWith('/') ? pathname.slice(1) : path.posix.join(path.posix.dirname(file), pathname);
  let resolved = pathname ? path.posix.normalize(target) : file;
  if (pathname && (!files.has(resolved) || pathname.endsWith('/'))) resolved = path.posix.join(resolved, 'index.html');
  if (!files.has(resolved)) return `broken internal link: ${link}`;
  if (fragment && !pages.get(resolved)?.ids.has(fragment)) return `missing fragment: ${link}`;
}

function checkSensitiveText(text) {
  const patterns = [
    ['email address', /[\w.!#$%&'*+/=?^_`{|}~-]+@[\w-]+(?:\.[\w-]+)+/i],
    ['private key', /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
    ['credential token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[\w]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-(?:proj-)?[\w-]{20,}|(?:sk|rk)_(?:live|test)_[\w]{12,}|AIza[\w-]{35}|xox[baprs]-[\w-]{10,})\b/],
    ['credential assignment', /\b(?:api[_-]?key|access[_-]?token|token|client[_-]?secret|secret|password)["']?\s*[:=]\s*["'][^"'\s]{8,}["']/i],
  ];
  return patterns.filter(([, pattern]) => pattern.test(text)).map(([label]) => `possible ${label}`);
}

function siteFiles(root, directory = '') {
  const files = [];
  for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
    if (['.git', 'node_modules'].includes(entry.name)) continue;
    const file = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...siteFiles(root, file));
    if (entry.isFile()) files.push(file);
  }
  return files;
}

function validateSite(root = path.resolve(__dirname, '..')) {
  const files = new Set(siteFiles(root));
  const errors = requiredFiles.filter(file => !files.has(file)).map(file => `missing file: ${file}`);
  const pages = new Map();
  for (const file of files) {
    if (!/\.(?:html|css|json|md|js|txt)$/i.test(file)) continue;
    const raw = fs.readFileSync(path.join(root, file), 'utf8');
    const findings = checkSensitiveText(raw);
    if (file === packFile) findings.push(...validatePack(raw));
    if (/\.html$/i.test(file)) {
      const page = inspectHtml(raw);
      pages.set(file, page);
      findings.push(...page.errors, ...validateContent(file, page));
    }
    errors.push(...findings.map(message => `${file}: ${message}`));
  }
  for (const [file, page] of pages) {
    for (const link of page.links) {
      const error = validateLink(file, link, files, pages);
      if (error) errors.push(`${file}: ${error}`);
    }
  }
  return errors;
}

module.exports = { validateSite, inspectHtml, validateContent, validateLink, validatePack, checkSensitiveText };

if (require.main === module) {
  const errors = validateSite();
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log('Site and selector pack checks passed.');
  }
}
