importScripts('scorer.js', 'filters-store.js', 'report.js', 'route.js', 'keeplist.js', 'pdf.js', 'drive.js');

const reportUrl = () => chrome.runtime.getURL('results.html');

// Today's KEEP driving list as a PDF, scoped to the selected report town (or last scored town).
async function buildKeepPdf(date) {
  const K = HouseKeepList;
  const [{ scores = {}, marks = {}, townView, lastScoredTown }, filters] = await Promise.all([
    chrome.storage.local.get(['scores', 'marks', 'townView', 'lastScoredTown']),
    HouseFilters.load(),
  ]);
  const hasTown = (t) => !!t && t !== 'all' && Object.values(scores).some((r) => HouseReport.townName(r) === t);
  const town = townView === 'all' ? 'All towns' : (hasTown(townView) ? townView : (hasTown(lastScoredTown) ? lastScoredTown : 'All towns'));
  const scopedScores = town === 'All towns'
    ? scores
    : Object.fromEntries(Object.entries(scores).filter(([, r]) => HouseReport.townName(r) === town));
  const { keep, gone } = K.keptHouses(scopedScores, marks, filters.cfg);
  const start = await K.locateStart(K.HOME);
  const found = await K.locateAll(keep);
  const { stops, total, minutes, road } = await K.routeByRoad(keep, found, start);
  const items = K.textReport({ town, stops, total, minutes, road, start, startText: K.HOME, gone, filterName: filters.active, marks });
  const made = date.toLocaleString('en-US', { timeZone: 'America/New_York', dateStyle: 'medium', timeStyle: 'short' });
  const text = JSON.stringify(items);
  const withTime = [items[0], { kind: 'sub', text: `Made ${made} (Eastern time)` }, ...items.slice(1)];
  const name = HouseDrive.fileName(date, town);
  return { name, text, bytes: HousePdf.make(withTime, { title: name.replace(/\.pdf$/, '') }) };
}

const drive = HouseDrive.create({ chrome, fetch: (...a) => fetch(...a), build: buildKeepPdf });
drive.startup(false);
chrome.runtime.onStartup.addListener(() => drive.startup(true));
chrome.runtime.onInstalled.addListener(() => drive.startup(true));
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === drive.ALARM) drive.save();
  else if (a.name === drive.DAY_ALARM) drive.dayCheck();
});
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && drive.isWatched(ch)) drive.changed(); });

chrome.action.onClicked.addListener(() => chrome.tabs.create({ url: reportUrl() }));

async function scanTabs() {
  const { scanTabs = {} } = await chrome.storage.session.get('scanTabs');
  return scanTabs;
}

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  (async () => {
    const tabs = await scanTabs();
    switch (msg.type) {
      case 'driveSaveNow':
        if (msg.town && (await chrome.storage.local.get('townView')).townView !== msg.town) {
          await chrome.storage.local.set({ townView: msg.town });
        }
        return reply(await drive.save({ interactive: true }));
      case 'driveDisconnect':
        return reply(await drive.disconnect());
      case 'openReport':
        await chrome.tabs.create({ url: reportUrl() });
        return reply({});
      case 'openFilters':
        await chrome.tabs.create({ url: chrome.runtime.getURL('filters.html') });
        return reply({});
      case 'openScan': {
        const t = await chrome.tabs.create({ url: msg.url, active: false, index: sender.tab.index + 1 });
        tabs[t.id] = sender.tab.id;
        await chrome.storage.session.set({ scanTabs: tabs });
        return reply({ tabId: t.id });
      }
      case 'amIScan':
        return reply({ scan: !!(sender.tab && tabs[sender.tab.id]), tabId: sender.tab && sender.tab.id });
      case 'closeTab':
        delete tabs[msg.tabId];
        await chrome.storage.session.set({ scanTabs: tabs });
        try { await chrome.tabs.remove(msg.tabId); } catch (e) { /* already closed */ }
        return reply({});
      case 'releaseTab':
        delete tabs[msg.tabId];
        await chrome.storage.session.set({ scanTabs: tabs });
        try { await chrome.tabs.update(msg.tabId, { active: true }); } catch (e) { /* closed */ }
        return reply({});
      default:
        return reply({});
    }
  })();
  return true;
});
