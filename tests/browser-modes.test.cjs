// Browser modes use temporary profiles, never the user's real browser data.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const {
  BrowserAdapter, browserExecutable, probeCdpEndpoint, listBrowserProfiles,
} = require('../dist/worker/brain/browser.cjs');

async function localPage(t) {
  const server = http.createServer((_, res) => res.end('<h1>Muon mode check</h1><label>Search<input aria-label="Search" value="initial"></label><button disabled>Unavailable</button>'));
  // Windows may allocate an ephemeral port that Chromium blocks (for example
  // 1723). Keep the local fixture in the normal high-port range instead.
  const {randomInt}=require('node:crypto');let listening=false;
  for(let attempt=0;attempt<30&&!listening;attempt++){
    try{await new Promise((resolve,reject)=>{const onError=error=>reject(error);server.once('error',onError);server.listen(randomInt(49152,65536),'127.0.0.1',()=>{server.removeListener('error',onError);resolve();});});listening=true;}
    catch(error){if(!['EADDRINUSE','EACCES'].includes(error.code))throw error;}
  }
  if(!listening)throw new Error('Could not allocate a high port for the browser fixture.');
  t.after(() => new Promise(r => server.close(r)));
  return `http://127.0.0.1:${server.address().port}/`;
}

test('profile discovery reads Local State names for Chrome and Edge', async t => {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'muon-profiles-'));
  t.after(() => fs.rmSync(local, { recursive: true, force: true }));
  const chromeData = path.join(local, 'Google', 'Chrome', 'User Data');
  fs.mkdirSync(path.join(chromeData, 'Profile 2'), { recursive: true });
  fs.writeFileSync(path.join(chromeData, 'Profile 2', 'Preferences'), '{}');
  fs.writeFileSync(path.join(chromeData, 'Local State'), JSON.stringify({
    profile: { info_cache: { Default: { name: 'Personal' }, 'Profile 2': { name: 'Work' } } },
  }));
  const previous = process.env.LOCALAPPDATA;
  process.env.LOCALAPPDATA = local;
  try {
    const profiles = await listBrowserProfiles();
    const chrome = profiles.filter(p => p.channel === 'chrome');
    assert.deepEqual(chrome.map(p => [p.profile, p.name]).sort(), [['Default', 'Personal'], ['Profile 2', 'Work']]);
  } finally { if (previous === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = previous; }
});

test('fresh mode opens a clean browser with no profile and no extension', async t => {
  const url = await localPage(t);
  const adapter = new BrowserAdapter();
  t.after(() => adapter.close());
  await assert.rejects(adapter.connect('', 'msedge', AbortSignal.timeout(5000), { mode: 'fresh', requireExisting: true }), /no saved login/i);
  const connected = await adapter.connect('', 'msedge', AbortSignal.timeout(60000), { mode: 'fresh', headless: true });
  assert.equal(connected.connected, true);
  assert.equal(connected.session, 'fresh:chromium');
  await adapter.navigate(url, AbortSignal.timeout(30000));
  assert.match((await adapter.observe({}, AbortSignal.timeout(30000))).text, /Muon mode check/);
  const input=await adapter.element({role:'textbox',name:'Search'},AbortSignal.timeout(30000));assert.equal(input.value,'initial');assert.equal(input.disabled,false);assert.ok(input.bounds.width>0);assert.equal(input.url,url);
  assert.equal((await adapter.element({role:'button',name:'Unavailable'},AbortSignal.timeout(30000))).disabled,true);
  await assert.rejects(adapter.element({role:'button',name:'Missing'},AbortSignal.timeout(30000)),/Target missing or ambiguous/);
  const media=await adapter.media({sampleMs:1000},AbortSignal.timeout(30000));assert.equal(media.present,false);assert.equal(media.playing,false);assert.equal(media.adPlaying,null);
  assert.doesNotMatch((await adapter.run('return navigator.userAgent;', AbortSignal.timeout(30000))).value, /Edg\//);
  await adapter.run('document.cookie="fixture=present; path=/"; return document.cookie;', AbortSignal.timeout(30000));
  await adapter.finishTask();assert.equal(adapter.connected,false);
  await adapter.connect('', 'msedge', AbortSignal.timeout(60000), { mode: 'fresh', headless: true });
  await adapter.navigate(url, AbortSignal.timeout(30000));
  assert.equal((await adapter.run('return document.cookie;', AbortSignal.timeout(30000))).value,'');
});

test('cdp mode attaches to a debuggable browser and closing Muon leaves it running', async t => {
  const url = await localPage(t);
  const exe = browserExecutable('chrome');
  assert.ok(exe, 'Chrome must be installed for this check');
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'muon-cdp-profile-'));
  const net = require('node:net');
  const port = await new Promise((resolve, reject) => {
    const s = net.createServer(); s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
  const chrome = spawn(exe, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    `--remote-debugging-address=127.0.0.1`, `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  t.after(async () => {
    try { chrome.kill(); } catch {}
    await Promise.race([new Promise(r => chrome.once('exit', r)), new Promise(r => setTimeout(r, 5000))]);
    try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch {}
  });
  const endpoint = `http://127.0.0.1:${port}`;
  let up = null;
  for (let i = 0; i < 60 && !up; i++) { up = await probeCdpEndpoint(endpoint, 1000).catch(() => null); if (!up) await new Promise(r => setTimeout(r, 250)); }
  assert.ok(up, 'test Chrome must expose its debugging endpoint');

  const adapter = new BrowserAdapter();
  t.after(() => adapter.close().catch(() => {}));
  const connected = await adapter.connect('', 'chrome', AbortSignal.timeout(60000), { mode: 'cdp', cdpEndpoint: endpoint });
  assert.equal(connected.connected, true);
  assert.match(connected.session, /^cdp:/);
  await adapter.navigate(url, AbortSignal.timeout(30000));
  assert.match((await adapter.observe({}, AbortSignal.timeout(30000))).text, /Muon mode check/);
  await adapter.close();
  assert.ok(await probeCdpEndpoint(endpoint, 2000), 'disconnecting Muon must not kill the attached browser');
});

test('existing mode requires a paired bridge and never starts a browser', async t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'muon-no-browser-'));
  const adapter = new BrowserAdapter(data);
  t.after(async () => { await adapter.shutdown(); fs.rmSync(data, { recursive: true, force: true }); });
  await assert.rejects(adapter.connect('', 'chrome', AbortSignal.timeout(10000), { mode: 'existing' }), /paired browser profile/i);
  assert.equal(adapter.connected, false);
});
