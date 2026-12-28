// QwenPaw keep-alive: log in to AgentScope Platform, open the app through the
// deploy page's "Open QWENPAW" button, and confirm the chat UI loads.
// A bare visit to the app URL returns the expired-link page even when logged
// in (verified 2026-11-26 in a GitHub runner) — the button click is what
// activates the link, exactly like opening it from the deploy page by hand.
// Runs in GitHub Actions (Playwright). Password from AGENTSCOPE_PASSWORD.
import { chromium } from 'playwright';

const LOGIN_URL = 'https://platform.agentscope.io/login';
const DEPLOY_URL = 'https://platform.agentscope.io/deploy';
const EMAIL = 'aliporcins@gmail.com';
const password = process.env.AGENTSCOPE_PASSWORD;

if (!password) {
  console.error('AGENTSCOPE_PASSWORD secret is not set');
  process.exit(1);
}

const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
try {
  // 1. Log in to the platform (the login page is a React SPA).
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[type="password"]', { timeout: 60000 });
  const emailInput = page.locator('input[type="email"]').first();
  if (await emailInput.count()) {
    await emailInput.fill(EMAIL);
  } else {
    await page.locator('input[type="text"], input:not([type])').first().fill(EMAIL);
  }
  await page.locator('input[type="password"]').first().fill(password);
  // 2026-12-09 fix: the login form now has a Terms-of-Service checkbox
  // above the submit button, and the submit button stays disabled until
  // it is checked. Filling email+password alone never enables it, which
  // is why button[type="submit"] clicks timed out (run 47958295083,
  // run 48179679206). Check it first, then wait for the button to enable.
  const checkbox = page.locator('input[type="checkbox"]').first();
  if (await checkbox.count()) {
    try {
      await checkbox.check({ timeout: 10000 });
      console.log('Terms checkbox checked');
    } catch (e) {
      console.log('Terms checkbox check failed (continuing):', e.message);
    }
  } else {
    console.log('No checkbox found on login form');
  }
  const submit = page.locator('button[type="submit"]').first();
  try {
    await page.waitForFunction(
      () => {
        const b = document.querySelector('button[type="submit"]');
        return b && !b.disabled;
      },
      null,
      { timeout: 30000 }
    );
    console.log('Submit button is enabled');
  } catch {
    const disabled = await submit.evaluate((b) => b.disabled).catch(() => 'unknown');
    console.log('Submit button still disabled after 30s, disabled =', disabled);
    throw new Error('Login submit button never became enabled (checkbox checked, fields filled)');
  }
  if (await submit.count()) {
    await submit.click();
  } else {
    const signIn = page.locator('button:has-text("Sign in"), button:has-text("Log in"), button:has-text("登录")').first();
    if (await signIn.count()) {
      await signIn.click();
    } else {
      await page.locator('input[type="password"]').first().press('Enter');
    }
  }
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 60000 });
  console.log('Logged in to AgentScope Platform');

  // 2. Open the app through the deploy page's Open button.
  await page.goto(DEPLOY_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  // 2026-12-28: Open QWENPAW text vanished (failing since 2026-12-11).
  // Wait for SPA render, dump page state for diagnosis, try variants.
  await page.waitForTimeout(8000);
  const dump = await page.evaluate(() => ({
    url: location.href,
    text: document.body.innerText.slice(0, 2000),
    buttons: [...document.querySelectorAll('button,a')].map(e => (e.innerText||'').trim()).filter(Boolean).slice(0, 60),
  }));
  console.log('Deploy page dump:', JSON.stringify(dump));
  // Dismiss cookie / notice overlays that can intercept clicks.
  for (const label of ['Necessary only', 'Got it']) {
    const b = page.getByRole('button', { name: label }).first();
    if (await b.count()) { try { await b.click({ timeout: 3000 }); console.log('Dismissed:', label); } catch {} }
  }
  // 2026-12-28 root cause: instance state is "Failed" ("Waiting for deploy
  // command..."), so there is no Open button at all — only "Recreate App".
  // Recreate (redeploy) it, then wait for the Open button to appear.
  if (dump.text.includes('Failed') && dump.buttons.includes('Recreate App')) {
    console.log('Instance Failed; clicking Recreate App');
    await page.getByRole('button', { name: 'Recreate App' }).first().click();
    await page.waitForTimeout(5000);
    // Confirm dialog if one appears.
    for (const label of ['Confirm', 'Recreate', 'OK', '确认', '确定']) {
      const b = page.getByRole('button', { name: label, exact: true }).first();
      if (await b.count() && await b.isVisible().catch(() => false)) {
        try { await b.click({ timeout: 3000 }); console.log('Confirmed recreate:', label); break; } catch {}
      }
    }
  }
  // Poll with reloads: recreate/deploy progress may need a fresh page.
  let openBtn = page.locator('button, a').filter({ hasText: /^\s*Open\s+QWENPAW\s*$/i }).first();
  const openDeadline = Date.now() + 600000;
  while (Date.now() < openDeadline) {
    if (await openBtn.isVisible().catch(() => false)) break;
    await page.waitForTimeout(30000);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(5000);
    const st = await page.evaluate(() => document.body.innerText.slice(0, 800)).catch(() => '');
    console.log('Deploy poll:', JSON.stringify(st.replace(/\n+/g, ' | ').slice(0, 500)));
    if (st.includes('Sign in to GitHub')) throw new Error('Recreate requires GitHub OAuth authorization (agentscope-platform) — needs one manual authorization in a browser');
    openBtn = page.locator('button, a').filter({ hasText: /^\s*Open\s+QWENPAW\s*$/i }).first();
  }
  await openBtn.waitFor({ state: 'visible', timeout: 10000 });
  const pagesBefore = context.pages().length;
  await openBtn.click();
  // The button opens the app in a new tab (or navigates this tab).
  let target = page;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const pages = context.pages();
    if (pages.length > pagesBefore) { target = pages[pages.length - 1]; break; }
    if (!page.url().includes('/deploy')) break;
    await page.waitForTimeout(1000);
  }
  console.log('App page URL:', target.url());

  // 3. Confirm the chat UI actually loads (not the loading screen,
  // and not the expired-link page).
  try {
    await target.waitForFunction(() => {
      return location.pathname.includes('/chat') || document.body.innerText.includes('Default');
    }, null, { timeout: 90000 });
  } catch {
    const text = (await target.evaluate(() => document.body.innerText)).slice(0, 500);
    if (text.includes('访问链接已失效')) throw new Error('App returned the expired-link page');
    throw new Error('Chat UI did not load within 90s; page text: ' + JSON.stringify(text));
  }
  console.log('App URL:', target.url());
  console.log('QwenPaw keep-alive OK');
} catch (err) {
  console.error('Keep-alive failed:', err.message);
  try { console.error('Failed at URL:', page.url()); } catch {}
  process.exit(1);
} finally {
  await browser.close();
}
