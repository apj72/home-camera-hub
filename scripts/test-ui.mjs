import { chromium } from 'playwright';
import { mkdtemp, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';

// This launches Google Chrome with a new, disposable profile. It never attaches
// to an existing browser, and never launches or reads a Brave profile.
const profile = await mkdtemp(path.join(os.tmpdir(), 'camera-hub-chrome-qa-'));
const output = path.resolve('test-results');
await mkdir(output, { recursive: true });
const context = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true, ignoreHTTPSErrors: process.env.RING_QA_LAN === '1', viewport: { width: 1440, height: 1100 }, args: ['--no-first-run', '--disable-extensions'] });
const page = await context.newPage();
await page.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.__copiedAddress = value; } }, configurable: true }); });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
async function checkTapoLive(target) {
  await target.locator('[data-live="tapo-outdoor"]').click();
  try {
    await target.waitForFunction(() => {
      const video = document.querySelector('#video-player');
      return video.videoWidth > 0 && !video.paused && video.readyState >= 2;
    }, undefined, { timeout: 45000 });
    const initial = await target.locator('#video-player').evaluate(video => ({ time: video.currentTime, width: video.videoWidth, height: video.videoHeight }));
    await target.waitForFunction(start => document.querySelector('#video-player').currentTime > start + 6, initial.time, { timeout: 20000 });
    assert.ok(await target.locator('#player-loading').isHidden());
    assert.equal(await target.locator('#video-player').evaluate(video => video.error), null);
    console.log(`PASS: sustained Tapo Live View (${initial.width}x${initial.height}) through ${new URL(target.url()).protocol}`);
  } finally {
    if (await target.locator('#player-dialog').evaluate(dialog => dialog.open)) {
      await Promise.all([target.waitForResponse(response => response.url().includes('/api/live/') && response.request().method() === 'DELETE'), target.locator('#close-player').click()]);
    }
  }
}
try {
  const response = await page.goto('http://localhost:8770', { waitUntil: 'networkidle' });
  assert.equal(response.status(), 200);
  await page.waitForSelector('.camera-card');
  assert.equal(await page.locator('.camera-card').count(), 7);
  assert.equal(await page.locator('.device-address').count(), 14);
  const copyAddress = page.locator('[data-copy-address]').first();
  const address = await copyAddress.getAttribute('data-copy-address');
  await copyAddress.click();
  assert.equal(await page.evaluate(() => window.__copiedAddress), address);
  await page.locator('[data-settings="nest-2"]').first().click();
  assert.ok(await page.locator('#camera-settings-form input[name="ipAddress"]').isVisible());
  assert.ok(await page.locator('#camera-settings-form input[name="macAddress"]').isVisible());
  assert.match(await page.locator('#camera-network-note').textContent(), /MAC:/);
  await page.locator('#close-settings').click();
  assert.ok(await page.locator('.camera-image img').count() >= 2);
  await page.screenshot({ path: path.join(output, 'overview-desktop.png'), fullPage: true });
  await page.locator('.camera-image[data-play]').first().click();
  await page.waitForFunction(() => document.querySelector('#video-player').readyState >= 2);
  assert.ok(await page.locator('#video-player').evaluate(video => video.videoWidth > 0));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#player-dialog').open);
  if (process.env.RING_QA_TAPO === '1') await checkTapoLive(page);
  if (process.env.RING_QA_LIVE === '1') {
    await page.locator('[data-live]').first().click();
    await page.waitForFunction(() => document.querySelector('#video-player').srcObject && document.querySelector('#video-player').readyState >= 2, undefined, { timeout: 35000 });
    const liveSize = await page.locator('#video-player').evaluate(video => `${video.videoWidth}x${video.videoHeight}`);
    assert.ok(!liveSize.startsWith('0x'));
    await page.locator('#close-player').click();
    console.log(`PASS: live Ring video plays in isolated Chrome (${liveSize}) and closes cleanly.`);
  }
  await page.locator('#camera-search').fill('Kitchen');
  assert.equal(await page.locator('.camera-card').count(), 1);
  assert.match(await page.locator('.camera-card h3').textContent(), /Kitchen/);
  await page.locator('#camera-search').fill('');
  await page.locator('[data-area="inside"]').click();
  assert.equal(await page.locator('.camera-card').count(), 3);
  await page.locator('[data-area="outside"]').click();
  assert.equal(await page.locator('.camera-card').count(), 4);
  await page.locator('[data-area="all"]').click();
  await page.locator('[data-nav="timeline"]').click();
  await page.locator('#filter-date').fill('2099-01-01');
  await page.locator('#filter-date').dispatchEvent('change');
  assert.match(await page.locator('#timeline-list').textContent(), /No recordings found/);
  await page.locator('#clear-filters').click();
  assert.ok(await page.locator('#timeline-list .recording-row').count() >= 2);
  await page.locator('[data-nav="connections"]').click();
  await page.locator('#tapo-form input[name="host"]').fill('8.8.8.8');
  await page.locator('#tapo-form input[name="username"]').fill('synthetic-test');
  await page.locator('#tapo-form input[name="password"]').fill('not-a-real-password');
  await page.locator('#tapo-form button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('#tapo-message').textContent.includes('private local IPv4'));
  await page.locator('[data-nav="storage"]').click();
  assert.ok((await page.locator('#storage-overview .storage-path').textContent()).includes('recordings'));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-nav="overview"]').click();
  await page.screenshot({ path: path.join(output, 'overview-mobile.png'), fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Mobile layout overflows horizontally');
  await page.locator('[data-settings="nest-2"]').first().click();
  assert.ok(await page.locator('#camera-settings-form input[name="macAddress"]').isVisible());
  await page.screenshot({ path: path.join(output, 'camera-settings-mobile.png'), fullPage: true });
  await page.locator('#close-settings').click();
  await page.locator('[data-nav="connections"]').click();
  await page.screenshot({ path: path.join(output, 'connections-mobile.png'), fullPage: true });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Mobile setup form overflows');
  assert.deepEqual(errors, []);
  if (process.env.RING_QA_LAN === '1') {
    await page.locator('[data-nav="network"]').click();
    await page.waitForFunction(() => document.querySelector('#network-code').value.length > 0);
    assert.equal(await page.locator('#network-code').getAttribute('type'), 'password');
    assert.ok(await page.locator('#network-code-section').isVisible());
    const response = await context.request.get('http://localhost:8770/api/network');
    assert.equal(response.status(), 200);
    const network = await response.json();
    assert.ok(network.enabled && network.urls.length && network.accessCode);
    const lanPage = await context.newPage();
    lanPage.on('pageerror', error => errors.push(error.message));
    const base = network.urls[0];
    await lanPage.goto(base, { waitUntil: 'networkidle' });
    assert.match(await lanPage.locator('h1').textContent(), /Welcome home/);
    await lanPage.screenshot({ path: path.join(output, 'lan-sign-in.png'), fullPage: true });
    assert.equal((await context.request.get(`${base}/api/state`)).status(), 401);
    await lanPage.locator('input[name="code"]').fill(network.accessCode);
    await lanPage.getByRole('button', { name: 'Sign in', exact: true }).click();
    await lanPage.waitForSelector('.camera-card');
    assert.equal(await lanPage.locator('.camera-card').count(), 7);
    assert.equal((await context.request.get(`${base}/api/network`)).status(), 403);
    await lanPage.locator('[data-nav="network"]').click();
    assert.ok(await lanPage.locator('#network-code-section').isHidden());
    assert.equal(await lanPage.locator('#network-code').inputValue(), '');
    await lanPage.locator('[data-nav="overview"]').click();
    await lanPage.locator('.camera-image[data-play]').first().click();
    await lanPage.waitForFunction(() => document.querySelector('#video-player').readyState >= 2);
    assert.ok(await lanPage.locator('#video-player').evaluate(video => video.videoWidth > 0));
    await lanPage.locator('#close-player').click();
    if (process.env.RING_QA_TAPO === '1') await checkTapoLive(lanPage);
    if (process.env.RING_QA_LAN_LIVE === '1') {
      await lanPage.locator('[data-live]').first().click();
      await lanPage.waitForFunction(() => document.querySelector('#video-player').srcObject && document.querySelector('#video-player').readyState >= 2, undefined, { timeout: 35000 });
      const size = await lanPage.locator('#video-player').evaluate(video => `${video.videoWidth}x${video.videoHeight}`);
      assert.ok(!size.startsWith('0x'));
      await lanPage.locator('#close-player').click();
      console.log(`PASS: Ring Live View through the HTTPS LAN address (${size}).`);
    }
    await lanPage.getByRole('button', { name: 'Sign out', exact: true }).click();
    await lanPage.waitForSelector('#network-login');
    assert.equal((await context.request.get(`${base}/api/state`)).status(), 401);
    assert.deepEqual(errors, []);
    console.log('PASS: HTTPS LAN sign-in, private-code protection, recording playback, and logout. Access code was never printed or saved in test artifacts.');
    await lanPage.close();
  }
  console.log('PASS: seven-camera desktop/mobile layout with IP/MAC rows, address copying, network settings, real recording playback, search, area/date filters, storage, setup validation, and no browser exceptions.');
  console.log(`Screenshots: ${output}`);
} finally { await context.close(); }
