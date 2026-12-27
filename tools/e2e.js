const puppeteer = require('puppeteer-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const ROOT = require('path').join(__dirname, '..');
  const ext = ROOT + '/extension';
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH,
    headless: true,
    userDataDir: '/tmp/hs-profile-' + Date.now(),
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`, '--host-resolver-rules=MAP www.zillow.com:443 127.0.0.1:8443', '--ignore-certificate-errors', '--no-sandbox', '--window-size=1400,1000'],
    defaultViewport: { width: 1400, height: 1000 },
  });
  const page = await browser.newPage();
  page.on('console', (m) => console.log('[page]', m.text()));
  await page.goto('https://www.zillow.com/sumter-sc/', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#house-scorer-panel', { timeout: 15000 });
  await page.screenshot({ path: ROOT + '/samples/shot_search_panel.png' });
  await page.evaluate(() => [...document.querySelectorAll('#house-scorer-panel button')].find((b) => /Score all/.test(b.textContent)).click());
  let text = '';
  for (let i = 0; i < 120; i++) {
    await sleep(3000);
    text = await page.$eval('#hs-status', (e) => e.innerText);
    if (i % 5 === 0) console.log('status:', text.replace(/\n/g, ' '), '| tabs:', (await browser.pages()).length);
    if (/Finished|Zillow wants/.test(text)) break;
  }
  console.log('FINAL:', text);
  await page.screenshot({ path: ROOT + '/samples/shot_search_done.png' });
  await sleep(2000);
  const pages = await browser.pages();
  const report = pages.find((p) => p.url().startsWith('chrome-extension://'));
  if (report) {
    await report.bringToFront();
    await sleep(1500);
    await report.screenshot({ path: ROOT + '/samples/shot_report.png', fullPage: true });
    console.log('price changes:', JSON.stringify(await report.$$eval('#report td.house', (tds) => tds.map((td) => [td.querySelector('a').innerText.split(',')[0], (td.querySelector('.pc') || {}).innerText || '', (td.querySelector('.scanned') || {}).innerText || '']))));
    console.log('report h1:', await report.$eval('h1', (e) => e.innerText));
    console.log('HOA cells:', JSON.stringify(await report.evaluate(() => {
      const t = document.querySelector('#report table');
      const col = [...t.querySelectorAll('th')].findIndex((th) => /^HOA/.test(th.innerText));
      return [...t.querySelectorAll('tbody tr')].map((tr) => [tr.querySelector('.house a').innerText.split(',')[0], tr.children[col].innerText.replace(/\n/g, ' | ')]);
    })));
    console.log('ruled out:', JSON.stringify(await report.$$eval('#report .notes .fail', (els) => els.map((e) => e.innerText))));
    console.log('town options:', await report.$$eval('#town option', (o) => o.map((x) => x.textContent).join(', ')));
    console.log('town sections:', await report.$$eval('#report h2.town', (els) => els.map((e) => e.innerText)));
    await report.select('#town', 'Conway');
    await sleep(800);
    console.log('Conway only:', await report.$eval('h1', (e) => e.innerText), '| rows:', await report.$$eval('#report tbody tr', (r) => r.length));
    await report.screenshot({ path: ROOT + '/samples/shot_report_conway.png', fullPage: true });
    await report.select('#town', 'all');
    await report.click('#group');
    await sleep(800);
    console.log('ungrouped town sections:', await report.$$eval('#report h2.town', (els) => els.length));
    // KEEP / NO marks and notes
    const clickMark = (section, idx, act) => report.evaluate((section, idx, act) => {
      const tables = document.querySelectorAll('#report table');
      tables[section].querySelectorAll('tbody tr')[idx].querySelector(`button[data-act="${act}"]`).click();
    }, section, idx, act);
    await clickMark(0, 0, 'no');
    await sleep(800);
    await clickMark(0, 0, 'keep');
    await sleep(800);
    // typing a note on an unmarked house must keep the cursor in the box until Save note is clicked
    await report.type('#report table tbody tr:not(.kept):not(.excluded) textarea.cmt', 'Look at roof');
    await sleep(1200);
    console.log('note box keeps focus:', await report.evaluate(() => document.activeElement.matches('textarea.cmt')),
      '| state:', await report.$eval('#report tbody tr:not(.kept):not(.excluded) .cmtmsg', (e) => e.innerText),
      '| stored before save:', JSON.stringify(Object.values((await report.evaluate(() => chrome.storage.local.get('marks'))).marks || {}).map((m) => m.comment || '')));
    await report.$eval('#report tbody tr:not(.kept):not(.excluded) textarea.cmt', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await report.type('#report table tbody tr.kept textarea.cmt', 'Nice yard, ask about the porch');
    await report.click('#report table tbody tr.kept button[data-save]');
    await sleep(1200);
    console.log('after Save note:', await report.$eval('#report tbody tr.kept .cmtmsg', (e) => e.innerText));
    console.log('drive status after Save note:', await report.$eval('#driveStatus', (e) => e.innerText), '| queued:', JSON.stringify(await report.evaluate(async () => { const { driveSync = {} } = await chrome.storage.local.get('driveSync'); return { dirty: !!driveSync.dirty, inSec: driveSync.dueAt ? Math.round((driveSync.dueAt - Date.now()) / 1000) : null }; })));
    // a draft being typed must survive a Drive status update, with the cursor where it was
    await report.click('#report table tbody tr.kept textarea.cmt');
    await report.keyboard.type(' draft');
    await report.click('#driveNow');
    await sleep(1500);
    await report.focus('#report table tbody tr.kept textarea.cmt');
    console.log('Save to Drive now (not set up):', await report.$eval('#driveStatus', (e) => e.innerText),
      '| draft kept:', await report.$eval('#report tbody tr.kept textarea.cmt', (e) => e.value), '|', await report.$eval('#report tbody tr.kept .cmtmsg', (e) => e.innerText));
    await report.$eval('#report tbody tr.kept textarea.cmt', (e) => { e.value = e.dataset.saved; e.dispatchEvent(new Event('input', { bubbles: true })); });
    // simultaneous writes for two houses must both survive
    await report.evaluate(() => {
      const rows = document.querySelectorAll('#report tbody tr:not(.kept)');
      rows[0].querySelector('button[data-act="keep"]').click();
      const ta = rows[1].querySelector('textarea.cmt');
      ta.value = 'Carport only';
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      rows[1].querySelector('button[data-save]').click();
      rows[1].querySelector('button[data-act="keep"]').click();
    });
    await sleep(1500);
    const { marks } = await report.evaluate(() => chrome.storage.local.get('marks'));
    console.log('concurrent marks:', JSON.stringify(Object.values(marks).map((m) => [m.mark, m.comment || ''])));
    await report.reload();
    await sleep(1500);
    console.log('after marks h1:', await report.$eval('h1', (e) => e.innerText));
    console.log('sections:', await report.$$eval('#report h2', (els) => els.map((e) => e.innerText)));
    console.log('saved note:', await report.$eval('tr.kept textarea.cmt', (e) => e.value));
    await report.screenshot({ path: ROOT + '/samples/shot_report_marks.png', fullPage: true });

    // Backup: save, wipe houses and a note, merge back in
    console.log('backup merge:', JSON.stringify(await report.evaluate(async () => {
      const backup = JSON.parse(JSON.stringify(await HouseFilters.backupData()));
      const { marks } = await chrome.storage.local.get('marks');
      const z = Object.keys(marks)[0];
      marks[z] = { ...marks[z], comment: 'newer note on this PC', updatedAt: Date.now() + 1000 };
      await chrome.storage.local.set({ scores: {}, marks });
      const counts = await HouseFilters.mergeBackup(backup);
      const after = await chrome.storage.local.get(['scores', 'marks']);
      let bad = null;
      try { await HouseFilters.mergeBackup({ foo: 1 }); } catch (e) { bad = e.message; }
      return { counts, houses: Object.keys(after.scores).length, keptNewerNote: after.marks[z].comment, bad };
    })));
    await sleep(1000);
    console.log('after restore h1:', await report.$eval('h1', (e) => e.innerText));

    // Filters page: edit, save under a new name (answering the name prompt)
    const fp = await browser.newPage();
    await fp.goto(report.url().replace('results.html', 'filters.html'));
    await sleep(1000);
    await fp.screenshot({ path: ROOT + '/samples/shot_filters.png', fullPage: true });
    await fp.$eval('[data-path="price.min"]', (e) => { e.value = ''; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await fp.click('#save');
    await sleep(500);
    console.log('blank field save:', await fp.$eval('#msg', (e) => e.innerText));
    await fp.$eval('[data-path="price.min"]', (e) => { e.value = '250000'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await fp.$eval('[data-path="age.max"]', (e) => { e.value = '25'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await fp.$eval('[data-path="sqft.maxNoUpstairs"]', (e) => { e.value = '2100'; e.dispatchEvent(new Event('input', { bubbles: true })); });
    await fp.$eval('[data-path="wants.sprinkler.on"]', (e) => { e.click(); });
    fp.once('dialog', (d) => { console.log('prompt:', d.message()); d.accept('Inside'); });
    await fp.click('#saveAs');
    await sleep(1000);
    console.log('filters msg:', await fp.$eval('#msg', (e) => e.innerText), '| options:', await fp.$$eval('#sets option', (o) => o.map((x) => x.textContent)));
    await fp.screenshot({ path: ROOT + '/samples/shot_filters_saved.png', fullPage: true });
    await report.bringToFront();
    await sleep(1000);
    console.log('report with Inside:', await report.$eval('h1', (e) => e.innerText), '| sub:', await report.$eval('.sub', (e) => e.innerText));
    console.log('columns:', await report.$$eval('#report table:first-of-type th', (t) => t.map((x) => x.innerText.split('\n')[0]).join(', ')));
    await report.screenshot({ path: ROOT + '/samples/shot_report_inside.png', fullPage: true });
    await report.select('#filter', 'Original checklist');
    await sleep(1000);
    console.log('report with Original:', await report.$eval('h1', (e) => e.innerText));
  } else console.log('no report tab; urls:', pages.map((p) => p.url()));
  const lp = await browser.newPage();
  await lp.goto('https://www.zillow.com/homedetails/1296-Winyah-St-Sumter-SC-29150/116199395_zpid/', { waitUntil: 'domcontentloaded' });
  await sleep(4000);
  console.log('listing panel:', (await lp.$eval('#hs-status', (e) => e.innerText)).replace(/\n/g, ' | '));
  await lp.screenshot({ path: ROOT + '/samples/shot_listing_panel.png' });
  for (const [name, path] of [['hoa', '45-Marsh-Hen-Dr-Little-River-SC-29566/200000001_zpid/'], ['leased', '15-Gull-Ct-Little-River-SC-29566/200000006_zpid/'], ['oldcut', '812-Elm-St-Conway-SC-29526/200000002_zpid/']]) {
    await lp.goto('https://www.zillow.com/homedetails/' + path, { waitUntil: 'domcontentloaded' });
    await sleep(4000);
    console.log(`listing panel (${name}):`, (await lp.$eval('#hs-status', (e) => e.innerText)).replace(/\n/g, ' | '));
    await lp.screenshot({ path: ROOT + `/samples/shot_listing_panel_${name}.png` });
  }

  // Print KEEP houses: mark every house KEEP, pick all but one, make the driving list
  if (report) {
    await report.bringToFront();
    await report.evaluate(async () => {
      const { scores, marks = {} } = await chrome.storage.local.get(['scores', 'marks']);
      for (const z of Object.keys(scores)) marks[z] = { ...(marks[z] || {}), mark: 'keep', updatedAt: Date.now() };
      await chrome.storage.local.set({ marks });
    });
    await sleep(800);
    const pp = await browser.newPage();
    await pp.goto(report.url().replace('results.html', 'print.html?town=all'));
    await sleep(1500);
    console.log('print towns:', await pp.$$eval('#town option', (o) => o.map((x) => x.textContent).join(', ')), '| houses:', await pp.$$eval('#list tbody tr', (r) => r.length));
    await pp.screenshot({ path: ROOT + '/samples/shot_print_pick.png', fullPage: true });
    await pp.click('#list tbody tr:last-child input');
    console.log('print start prefilled:', await pp.$eval('#start', (e) => e.value));
    await pp.$eval('#start', (e) => { e.value = ''; });
    await pp.type('#start', '200 N Main St, Sumter, SC 29150');
    await pp.click('#make');
    await pp.waitForFunction(() => document.getElementById('out').style.display !== 'none', { timeout: 120000 });
    console.log('print sheet:', await pp.$eval('.sheet h1', (e) => e.innerText), '|', await pp.$eval('.sheet .sub', (e) => e.innerText));
    console.log('stops:', JSON.stringify(await pp.$$eval('.stop', (els) => els.map((e) => [e.querySelector('.addr').innerText, (e.querySelector('.leg') || {}).innerText || '', (e.querySelector('.warn') || {}).innerText || '']))));
    console.log('maps links:', await pp.$$eval('.maps a', (a) => a.length));
    await pp.screenshot({ path: ROOT + '/samples/shot_print_sheet.png', fullPage: true });
    await pp.pdf({ path: ROOT + '/samples/print_sheet.pdf', format: 'letter' });
  }

  // Rescan a day later: 77 Oak Rd and 3 Lake Dr drop out of the search (77 Oak is now under contract, 3 Lake is still for sale),
  // and 9 Pine Ln is still in the search but Zillow's page data says it's pending.
  if (report) {
    await page.goto('https://www.zillow.com/__set?drop=200000004,200000005&text=200000004:Under%20contract&json=200000005:FOR_SALE&json=200000003:PENDING');
    await report.evaluate(async () => {
      const { scores } = await chrome.storage.local.get('scores');
      for (const r of Object.values(scores)) r.scoredAt -= 2 * 86400e3;
      await chrome.storage.local.set({ scores });
    });
    await page.goto('https://www.zillow.com/sumter-sc/', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#house-scorer-panel', { timeout: 15000 });
    await page.evaluate(() => [...document.querySelectorAll('#house-scorer-panel button')].find((b) => /Score all/.test(b.textContent)).click());
    for (let i = 0; i < 120; i++) {
      await sleep(3000);
      text = await page.$eval('#hs-status', (e) => e.innerText);
      if (/Finished|Zillow wants/.test(text)) break;
    }
    console.log('RESCAN:', text.replace(/\n/g, ' '));
    await report.bringToFront();
    await report.reload();
    await sleep(1500);
    console.log('rescan h1:', await report.$eval('h1', (e) => e.innerText));
    console.log('section headings:', JSON.stringify(await report.$$eval('#report h2, #report h3', (els) => els.map((e) => e.innerText))));
    console.log('status lines:', JSON.stringify(await report.$$eval('#report td.house', (tds) => tds.map((td) => [td.querySelector('a').innerText.split(',')[0], (td.querySelector('.gone, .missing') || {}).innerText || '']).filter((x) => x[1]))));
    await report.screenshot({ path: ROOT + '/samples/shot_report_status.png', fullPage: true });
    const pp2 = await browser.newPage();
    await pp2.goto(report.url().replace('results.html', 'print.html?town=all'));
    await sleep(1500);
    console.log('print after rescan:', await pp2.$$eval('#list tbody tr', (r) => r.length), '|', await pp2.$eval('#list', (e) => (e.querySelector('.gonenote') || {}).innerText || ''));
    const lp2 = await browser.newPage();
    await lp2.goto('https://www.zillow.com/homedetails/77-Oak-Rd-Longs-SC-29568/200000004_zpid/', { waitUntil: 'domcontentloaded' });
    await sleep(4000);
    console.log('listing panel (under contract):', (await lp2.$eval('#hs-status', (e) => e.innerText)).replace(/\n/g, ' | '));
  }
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
