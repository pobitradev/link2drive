/* Link2Drive v1.1 — page logic.
 *
 * Flow: the browser owns a random owner id (localStorage). It connects
 * Google Drive once (server-side OAuth), then starts transfers with a
 * client-generated job id so it can poll /api/transfer-status for
 * progress while the start request is still running.
 *
 * #demo / #demo-done in the URL hash render a fake connected +
 * transferring state for design QA screenshots only — no API is
 * called and nothing is transferred.
 */
'use strict';

var L2D_VERSION = '1.1';

/* ------------------------------- helpers ------------------------------ */

function $(id) { return document.getElementById(id); }

function fmtBytes(n) {
  if (n === null || n === undefined || isNaN(n)) return '—';
  var units = ['B', 'KB', 'MB', 'GB', 'TB'];
  var v = Number(n), i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? v : v.toFixed(v >= 100 ? 0 : 1)) + ' ' + units[i];
}

function fmtSpeed(bps) {
  if (!bps) return '';
  return fmtBytes(bps) + '/s';
}

var toastTimer = null;
function toast(msg, ms) {
  var t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, ms || 3600);
}

function getOwner() {
  var id = null;
  try { id = localStorage.getItem('l2d-owner'); } catch (e) { /* ignore */ }
  if (!id || !/^[A-Za-z0-9-]{16,64}$/.test(id)) {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    id = Array.prototype.map.call(bytes, function (b) {
      return ('0' + b.toString(16)).slice(-2);
    }).join('');
    try { localStorage.setItem('l2d-owner', id); } catch (e) { /* ignore */ }
  }
  return id;
}

function newJobId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  var bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.prototype.map.call(bytes, function (b) {
    return ('0' + b.toString(16)).slice(-2);
  }).join('');
}

/* -------------------------------- theme ------------------------------- */

(function initThemeToggle() {
  var meta = document.querySelector('meta[name="theme-color"]');
  function syncMeta() {
    var light = document.documentElement.getAttribute('data-theme') === 'light';
    if (meta) meta.setAttribute('content', light ? '#f5f8f7' : '#0a0f13');
  }
  syncMeta();
  $('themeToggle').addEventListener('click', function () {
    var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('l2d-theme', next); } catch (e) { /* ignore */ }
    syncMeta();
  });
})();

/* ------------------------------ info pop ------------------------------ */

(function initInfo() {
  var pop = $('infoPop'), scrim = $('infoScrim');
  function open() { pop.hidden = false; scrim.hidden = false; }
  function close() { pop.hidden = true; scrim.hidden = true; }
  $('infoBtn').addEventListener('click', open);
  $('infoClose').addEventListener('click', close);
  scrim.addEventListener('click', close);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(); });
})();

/* ----------------------------- demo (QA) ------------------------------ */

var DEMO = /(^|#)demo/.test(location.hash);
var DEMO_DONE = /demo-done/.test(location.hash);

function renderDemo() {
  $('driveDot').className = 'dot dot-on';
  $('driveText').textContent = 'Google Drive: connected';
  $('disconnectBtn').hidden = false;
  $('progressBox').hidden = false;
  $('progName').textContent = 'big-video-course.zip';
  $('progPct').textContent = '62%';
  $('progBar').style.width = '62%';
  $('progStats').textContent = 'Uploaded 812 MB of 1.28 GB · 9.4 MB/s';
  if (DEMO_DONE) {
    $('progressBox').hidden = true;
    var rb = $('resultBox');
    rb.hidden = false;
    var rt = $('resultText');
    rt.className = 'result-text ok';
    rt.textContent = '✓ Saved to your Drive as “big-video-course.zip” (1.28 GB).';
  }
}

/* ---------------------------- drive status ---------------------------- */

var owner = getOwner();
var driveConnected = false;

function setDriveUI(connected, configured) {
  driveConnected = connected;
  $('driveDot').className = 'dot ' + (connected ? 'dot-on' : 'dot-off');
  $('driveText').textContent = connected ? 'Google Drive: connected' : 'Google Drive: not connected';
  $('connectBtn').hidden = connected || !configured;
  $('disconnectBtn').hidden = !connected;
  $('configNote').hidden = configured;
  $('startBtn').disabled = !connected;
}

function loadDriveStatus() {
  if (DEMO) { renderDemo(); return; }
  fetch('/api/auth-status?owner=' + encodeURIComponent(owner), { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) { if (d && d.ok) setDriveUI(!!d.connected, !!d.configured); })
    .catch(function () { $('driveText').textContent = 'Google Drive: status unavailable'; });
}

$('connectBtn').addEventListener('click', function () {
  location.href = '/api/auth-start?owner=' + encodeURIComponent(owner);
});

$('disconnectBtn').addEventListener('click', function () {
  fetch('/api/auth-disconnect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner: owner }),
  }).then(function () {
    setDriveUI(false, true);
    toast('Drive disconnected.');
  }).catch(function () { toast('Could not disconnect. Try again.'); });
});

/* ------------------------------ transfer ------------------------------ */

var activeJobId = null;
var pollTimer = null;
var transferSettled = false;

function showProgress(job) {
  $('progressBox').hidden = false;
  $('resultBox').hidden = true;
  $('progName').textContent = job.filename || (job.sourceHost ? 'Downloading from ' + job.sourceHost + '…' : 'Starting…');
  var pct = null;
  if (job.size) pct = Math.min(100, Math.round((job.uploaded / job.size) * 100));
  $('progTrack').classList.toggle('indeterminate', pct === null);
  $('progBar').style.width = pct === null ? '' : pct + '%';
  $('progPct').textContent = pct === null ? '' : pct + '%';
  var parts = [];
  if (job.size) parts.push('Uploaded ' + fmtBytes(job.uploaded) + ' of ' + fmtBytes(job.size));
  else parts.push('Downloaded ' + fmtBytes(job.downloaded));
  if (job.size && job.downloaded !== job.uploaded) parts.push('downloaded ' + fmtBytes(job.downloaded));
  var sp = fmtSpeed(job.speedBps);
  if (sp) parts.push(sp);
  $('progStats').textContent = parts.join(' · ');
}

function showResult(job) {
  $('progressBox').hidden = true;
  var rb = $('resultBox');
  rb.hidden = false;
  var rt = $('resultText');
  if (job.status === 'done') {
    rt.className = 'result-text ok';
    rt.textContent = '✓ Saved to your Drive as “' + (job.driveFileName || job.filename || 'file') + '”' +
      (job.size ? ' (' + fmtBytes(job.size) + ')' : '') + '.';
  } else if (job.status === 'canceled') {
    rt.className = 'result-text';
    rt.textContent = 'Transfer canceled. Nothing was saved to Drive.';
  } else {
    rt.className = 'result-text err';
    rt.textContent = job.error || 'The transfer failed. Please try again.';
  }
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

function settle(job) {
  if (transferSettled) return;
  transferSettled = true;
  stopPolling();
  activeJobId = null;
  $('startBtn').disabled = !driveConnected;
  $('urlInput').disabled = false;
  $('cancelBtn').disabled = false;
  if (job) showResult(job);
}

function pollOnce() {
  if (!activeJobId) return;
  fetch('/api/transfer-status?id=' + encodeURIComponent(activeJobId) + '&owner=' + encodeURIComponent(owner), { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || !d.ok || !d.job) return;
      var job = d.job;
      if (job.status === 'done' || job.status === 'error' || job.status === 'canceled') settle(job);
      else showProgress(job);
    })
    .catch(function () { /* one failed poll is not fatal */ });
}

$('transferForm').addEventListener('submit', function (e) {
  e.preventDefault();
  if (DEMO) { toast('Demo mode — nothing is transferred.'); return; }
  var url = $('urlInput').value.trim();
  if (!url) { toast('Paste a download link first.'); return; }
  if (!driveConnected) { toast('Connect Google Drive first.'); return; }

  transferSettled = false;
  activeJobId = newJobId();
  $('startBtn').disabled = true;
  $('urlInput').disabled = true;
  $('resultBox').hidden = true;
  showProgress({ filename: null, sourceHost: null, downloaded: 0, uploaded: 0, size: null, speedBps: 0 });

  var jobId = activeJobId;
  fetch('/api/transfer', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner: owner, url: url, jobId: jobId }),
  })
    .then(function (r) { return r.json().then(function (d) { return { status: r.status, d: d }; }); })
    .then(function (out) {
      if (activeJobId !== jobId) return;
      if (out.d && out.d.job) settle(out.d.job);
      else settle({ status: 'error', error: (out.d && out.d.error) || 'The transfer failed. Please try again.' });
    })
    .catch(function () {
      // The long request can drop if the server session ends early;
      // polling gets the last word before we call it an error.
      if (activeJobId !== jobId) return;
      setTimeout(function () {
        if (!transferSettled) {
          pollOnce();
          setTimeout(function () {
            if (!transferSettled) settle({ status: 'error', error: 'The connection to the server was lost. Very large files can hit the server time limit — see the ⓘ note.' });
          }, 2500);
        }
      }, 600);
    });

  stopPolling();
  pollTimer = setInterval(pollOnce, 1000);
  pollOnce();
});

$('cancelBtn').addEventListener('click', function () {
  if (!activeJobId || DEMO) return;
  $('cancelBtn').disabled = true;
  $('cancelBtn').textContent = 'Canceling…';
  fetch('/api/transfer-cancel', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner: owner, id: activeJobId }),
  }).catch(function () { /* the poll will show the outcome */ });
});

$('againBtn').addEventListener('click', function () {
  $('resultBox').hidden = true;
  $('urlInput').value = '';
  $('urlInput').focus();
});

/* --------------------------- boot + version --------------------------- */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js').catch(function () { /* optional */ });
  });
}

(function boot() {
  var params = new URLSearchParams(location.search);
  var flag = params.get('drive');
  if (flag === 'connected') toast('Google Drive connected ✓');
  if (flag === 'error') toast('Drive connection failed. Please try again.');
  if (flag) {
    params.delete('drive');
    var qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
  }
  loadDriveStatus();
})();

/* Version self-check (ProxyPulse pattern): if the deployed page is
   newer than this script, reload once so a stale cached shell never
   runs old logic. */
(function versionCheck() {
  if (DEMO) return;
  try {
    if (sessionStorage.getItem('l2d-ver-checked') === L2D_VERSION) return;
  } catch (e) { /* ignore */ }
  fetch('/?l2dver=' + encodeURIComponent(L2D_VERSION), { cache: 'no-store' })
    .then(function (r) { return r.text(); })
    .then(function (html) {
      var m = html.match(/link2drive-version:([\d.]+)/);
      try { sessionStorage.setItem('l2d-ver-checked', L2D_VERSION); } catch (e) { /* ignore */ }
      if (!m) return;
      var live = m[1].split('.').map(Number);
      var mine = L2D_VERSION.split('.').map(Number);
      for (var i = 0; i < Math.max(live.length, mine.length); i++) {
        if ((live[i] || 0) > (mine[i] || 0)) { location.reload(); return; }
        if ((live[i] || 0) < (mine[i] || 0)) return;
      }
    })
    .catch(function () { /* offline etc. — stay as we are */ });
})();
