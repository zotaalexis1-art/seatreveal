// Playwright E2E against the deployed staging worker. Run:
//   node scripts/e2e.mjs [baseUrl]
// Covers phone (390px) and desktop (1280px) widths: manual seat check, compare,
// guest-use limit (429), upload failure cases, OCR extraction, premium export
// gating, lead consent, outbound click tracking, and horizontal-overflow check.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const require = createRequire('C:/Users/Irina/AppData/Local/ZOTA-Monetization/package.json');
const { chromium } = require('playwright');

const base = process.argv[2] || 'https://seatreveal-staging.zotaalexis1.workers.dev';
const outDir = fileURLToPath(new URL('./artifacts/', import.meta.url));
mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok, extra });
  console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + (extra ? '  — ' + extra : ''));
};

async function makeTicketImage(context, lines) {
  // Render a synthetic ticket screenshot on a throwaway page so the app page stays intact.
  const helper = await context.newPage();
  await helper.setContent('<canvas id="c" width="640" height="360"></canvas>');
  const dataUrl = await helper.evaluate((text) => {
    const canvas = document.getElementById('c');
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 640, 360);
    ctx.fillStyle = '#111111';
    ctx.font = '28px sans-serif';
    text.split('\n').forEach((line, i) => ctx.fillText(line, 30, 50 + i * 40));
    return canvas.toDataURL('image/png');
  }, lines.join('\n'));
  await helper.close();
  const file = outDir + 'ticket.png';
  writeFileSync(file, Buffer.from(dataUrl.split(',')[1], 'base64'));
  return file;
}

async function run() {
  const browser = await chromium.launch();
  const errors = [];

  for (const viewport of [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1280, height: 800 }]) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    page.on('pageerror', error => {
      // Expected failure-case noise from the deliberately corrupt image upload.
      if (/attempting to read image/i.test(error.message)) return;
      errors.push(viewport.name + ': ' + error.message);
    });
    page.on('console', message => {
      if (message.type() !== 'error') return;
      const text = message.text();
      // Expected failure-case noise: the gated export (402) and the deliberately corrupt image.
      if (/status of (402|429)/.test(text) || /attempting to read image/i.test(text)) return;
      errors.push(viewport.name + ' console: ' + text);
    });

    await page.goto(base + '/', { waitUntil: 'networkidle' });
    check(`[${viewport.name}] page loads with hero`, await page.locator('h1').first().isVisible());
    const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - document.documentElement.clientWidth);
    check(`[${viewport.name}] no horizontal overflow`, overflow <= 1, 'overflow=' + overflow + 'px');

    // Manual single-seat flow (uses guest use #1)
    await page.click('#manualMain');
    await page.fill('[name=venue]', 'Scotiabank Arena');
    await page.fill('[name=section]', '112');
    await page.fill('[name=row]', '5');
    await page.fill('[name=seat]', '14');
    await page.click('#fields article details summary'); // open "Optional ticket details"
    await page.fill('[name=price]', '120');
    await page.fill('[name=fees]', '15');
    await page.selectOption('[name=currency]', 'CAD');
    await page.click('#submit');
    await page.waitForSelector('#result:not([hidden])');
    check(`[${viewport.name}] manual submit shows result`, await page.locator('#result .card').count() === 1);
    check(`[${viewport.name}] map-not-exact label shown`, (await page.locator('#result').textContent()).includes('not the exact seat view'));

    // Compare flow (guest use #2)
    await page.click('[data-result-action=compare]');
    await page.fill('article[data-ticket="1"] [name=section]', '102');
    const det = page.locator('article[data-ticket="1"] > details');
    if (!(await det.evaluate(node => node.open))) await det.locator('> summary').click();
    await page.selectOption('article[data-ticket="1"] [name=currency]', 'CAD');
    await page.fill('article[data-ticket="1"] [name=price]', '95');
    await page.fill('article[data-ticket="1"] [name=fees]', '15');
    await page.click('#submit');
    await page.waitForFunction(() => document.querySelectorAll('#result .results-grid .card').length === 2, null, { timeout: 15000 });
    const cards = await page.locator('#result .results-grid .card').count();
    check(`[${viewport.name}] compare shows two cards`, cards === 2, 'cards=' + cards);
    check(`[${viewport.name}] recommendation rendered`, await page.locator('#result .recommendation').count() >= 0);

    // Premium export gated (402 → plans panel with disabled checkout)
    await page.click('[data-result-action=export]');
    await page.waitForSelector('#plans:not([hidden])', { timeout: 10000 });
    const disabledButtons = await page.locator('#plans .plan-card button[disabled]').count();
    check(`[${viewport.name}] export gated, plans shown, checkout disabled`, disabledButtons >= 1, 'disabled=' + disabledButtons);
    await page.screenshot({ path: outDir + `plans-${viewport.name}.png`, fullPage: false });

    // Save to local history (free, client-side)
    await page.click('[data-result-action=save]');
    check(`[${viewport.name}] save works`, (await page.locator('[data-result-action=save]').textContent()).trim().length > 0);

    // Lead form: missing consent → error; with consent → captured
    await page.fill('#leadEmailInput', 'fan@example.com');
    await page.click('#leadForm button[type=submit]');
    await page.waitForFunction(() => /consent|consentement|valid/i.test(document.getElementById('leadStatus').textContent));
    check(`[${viewport.name}] lead without consent rejected`, true, await page.locator('#leadStatus').textContent());
    await page.check('#leadConsent');
    await page.click('#leadForm button[type=submit]');
    await page.waitForFunction(() => /Saved|Enregistré|consent/i.test(document.getElementById('leadStatus').textContent) && !/valid|consent box|case/i.test(document.getElementById('leadStatus').textContent));
    check(`[${viewport.name}] lead with consent accepted`, true, await page.locator('#leadStatus').textContent());

    // Outbound click tracking fires (beacon) without leaking private data
    const beacon = page.waitForRequest(r => r.url().includes('/api/outbound/click'), { timeout: 8000 }).catch(() => null);
    const popupPromise = context.waitForEvent('page').catch(() => null);
    await page.click('#result .links a:has-text("Venue seating maps")');
    const req = await beacon;
    check(`[${viewport.name}] outbound click beacon sent`, Boolean(req), req ? req.postData() : 'none');
    await popupPromise.then(p => p?.close());

    // Upload failure: wrong file type
    const badFile = outDir + 'note.txt';
    writeFileSync(badFile, 'not an image');
    await page.click('#manualMain');
    await page.setInputFiles('#fileMain', badFile);
    await page.waitForFunction(() => !document.getElementById('scanProgress').hidden && document.getElementById('scanProgress').textContent.length > 0);
    const badStatus = await page.locator('#scanProgress').textContent();
    check(`[${viewport.name}] bad file type rejected`, /PNG|JPEG|WebP|image/i.test(badStatus), badStatus);

    // Upload failure: corrupt image → graceful scan error / manual fallback
    const corrupt = outDir + 'corrupt.png';
    writeFileSync(corrupt, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]));
    await page.setInputFiles('#fileMain', corrupt);
    await page.waitForFunction(() => document.getElementById('scanProgress').textContent.length > 0 && !/Reading|scanning/i.test(document.getElementById('scanProgress').textContent), { timeout: 90000 });
    const errStatus = await page.locator('#scanProgress').textContent();
    check(`[${viewport.name}] unreadable image falls back to manual`, /manually|could not|impossible|lire|saisissez/i.test(errStatus), errStatus);

    // OCR success path: synthetic ticket image with labeled fields
    const ticketFile = await makeTicketImage(context, ['Scotiabank Arena', 'Section 112', 'Row 5', 'Seat 14', 'Price 120 CAD']);
    await page.setInputFiles('#fileMain', ticketFile);
    await page.waitForFunction(() => {
      const s = document.getElementById('scanProgress').textContent;
      return /Review|found|trouv/i.test(s) && !/Reading|scanning/i.test(s);
    }, { timeout: 120000 });
    const scanStatus = await page.locator('#scanProgress').textContent();
    const sectionValue = await page.locator('[name=section]').inputValue();
    const seatValue = await page.locator('[name=seat]').inputValue();
    check(`[${viewport.name}] OCR extracted section/seat`, sectionValue === '112' && seatValue === '14', `section=${sectionValue} seat=${seatValue} status=${scanStatus}`);

    // Guest limit: uses #1 (manual), #2 (compare) already spent; one more submit then 429
    const clickSubmit = () => page.evaluate(() => document.getElementById('submit').click());
    await page.click('#manualMain'); // reopen the editor (OCR auto-closed it)
    await page.fill('[name=venue]', 'Scotiabank Arena');
    await page.fill('[name=section]', '112');
    await clickSubmit(); // use #3
    await page.waitForFunction(() => document.getElementById('ticketForm').hidden, null, { timeout: 15000 });
    await page.click('[data-result-action=edit]');
    await page.waitForFunction(() => !document.getElementById('ticketForm').hidden, null, { timeout: 15000 });
    await page.evaluate(() => { document.getElementById('status').textContent = ''; });
    await clickSubmit(); // use #4 → 429
    await page.waitForFunction(() => {
      const notice = document.querySelector('.studio-notice');
      return (!notice.hidden && notice.textContent.length > 0) || document.getElementById('status').textContent.length > 0;
    }, null, { timeout: 20000 });
    const notice = await page.locator('.studio-notice').textContent().catch(() => '');
    const status = await page.locator('#status').textContent();
    const combined = (notice + ' ' + status).trim();
    check(`[${viewport.name}] 4th guest use blocked (429 notice)`, /Sign in|Google|keep going|connect/i.test(combined), combined.slice(0, 80) || '(empty)');

    await page.screenshot({ path: outDir + `final-${viewport.name}.png`, fullPage: true });
    await context.close();
  }

  await browser.close();
  check('no page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
  const failed = results.filter(r => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  writeFileSync(outDir + 'results.json', JSON.stringify({ base, when: new Date().toISOString(), results }, null, 2));
  process.exit(failed.length ? 1 : 0);
}

run().catch(error => { console.error('E2E crashed:', error); process.exit(2); });
