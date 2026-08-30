/* TN EB Calculator — frontend behaviour (UI + server calls). */
(function () {
  'use strict';

  // ---- Service worker registration ------------------------------------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/static/sw.js').catch(function () {
        // Not critical: the app still works without a service worker.
      });
    });
  }

  // ---- PWA download popup ------------------------------------------------
  // Offers to install the app and can be dismissed with the × or
  // "Not now" — it then stays silent for the rest of the session.
  var deferredPrompt = null;
  var installOverlay = document.getElementById('installOverlay');
  var installConfirm = document.getElementById('installConfirm');
  var installLater = document.getElementById('installLater');
  var installClose = document.getElementById('installClose');
  var installSteps = document.getElementById('installSteps');

  function isMobile() {
    return window.matchMedia &&
      window.matchMedia('(max-width: 820px)').matches;
  }

  function isStandalone() {
    return (window.matchMedia &&
      window.matchMedia('(display-mode: standalone)').matches) ||
      (navigator.standalone === true);
  }

  function installDismissed() {
    try {
      return sessionStorage.getItem('tn_eb_install_dismissed') === '1';
    } catch (e) {
      return false;
    }
  }

  function dismissInstallPopup() {
    try {
      sessionStorage.setItem('tn_eb_install_dismissed', '1');
    } catch (e) { /* ignore */ }
    hideInstallPopup();
  }

  function showInstallPopup() {
    if (!installOverlay || installDismissed() || isStandalone()) return;
    installOverlay.hidden = false;
    installOverlay.setAttribute('aria-hidden', 'false');
  }

  function hideInstallPopup() {
    if (!installOverlay) return;
    installOverlay.hidden = true;
    installOverlay.setAttribute('aria-hidden', 'true');
  }

  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    deferredPrompt = e;
    showInstallPopup();
  });

  function showInstallSteps() {
    if (!installSteps) return;
    var isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    var steps = isIOS
      ? ['Tap the Share button in Safari.',
         'Choose "Add to Home Screen".',
         'Tap "Add" and the app will appear on your home screen.']
      : ['Open the browser menu (three dots).',
         'Choose "Install app" or "Add to Home screen".',
         'Confirm to place the app on your home screen.'];
    installSteps.innerHTML = '';
    steps.forEach(function (step) {
      var li = document.createElement('li');
      li.textContent = step;
      installSteps.appendChild(li);
    });
    installSteps.hidden = false;
  }

  if (installConfirm) {
    installConfirm.addEventListener('click', function () {
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.then(function () { /* ignore */ });
        deferredPrompt = null;
      } else {
        // Not installable through the browser prompt (e.g. iOS Safari):
        // show manual steps inside the popup.
        showInstallSteps();
      }
    });
  }

  if (installLater) {
    installLater.addEventListener('click', dismissInstallPopup);
  }

  if (installClose) {
    installClose.addEventListener('click', dismissInstallPopup);
  }

  window.addEventListener('appinstalled', function () {
    hideInstallPopup();
  });

  // Phones that never fire beforeinstallprompt (i.e. iOS) get the nudge too.
  window.addEventListener('load', function () {
    setTimeout(function () {
      if (isMobile() && !deferredPrompt) showInstallPopup();
    }, 3200);
  });

  // ---- Mobile navigation toggle ---------------------------------------
  var navToggle = document.getElementById('navToggle');
  var siteNav = document.getElementById('siteNav');

  if (navToggle && siteNav) {
    navToggle.addEventListener('click', function () {
      var open = siteNav.classList.toggle('open');
      navToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    siteNav.querySelectorAll('a, button').forEach(function (item) {
      item.addEventListener('click', function () {
        siteNav.classList.remove('open');
        navToggle.setAttribute('aria-expanded', 'false');
      });
    });
  }

  // ---- Browser-local history (anonymous users) ------------------------
  var LS_KEY = 'tn_eb_browser_history';

  function readLocalHistory() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      var list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function writeLocalHistory(list) {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  // ---- "My Calculations" + landing: browser-local history -------------
  var localBindings = [];

  function makeLocalCard(r) {
    var card = document.createElement('article');
    card.className = 'card history-card';

    var meta = document.createElement('div');
    meta.className = 'history-meta';

    var date = document.createElement('span');
    date.className = 'history-date';
    var d = new Date(r.datetime);
    date.textContent = (!isNaN(d.getTime()))
      ? d.toLocaleDateString(undefined, { day: '2-digit', month: 'short', year: 'numeric' }) +
        ' · ' + d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : '';

    var badge = document.createElement('span');
    badge.className = 'history-badge';
    badge.textContent = r.method === 'meter' ? 'Meter Readings' : 'Direct Units';

    meta.appendChild(date);
    meta.appendChild(badge);

    var readings = document.createElement('div');
    if (r.method === 'meter') {
      readings.className = 'history-readings';
      readings.textContent = r.previous + ' → ' + r.current;
    } else {
      readings.className = 'history-readings history-direct';
      readings.textContent = 'Direct units';
    }

    var row = document.createElement('div');
    row.className = 'history-row';
    var units = document.createElement('span');
    units.className = 'history-units';
    units.textContent = r.units + ' Units';
    var charge = document.createElement('span');
    charge.className = 'history-charge';
    charge.textContent = r.total;
    row.appendChild(units);
    row.appendChild(charge);

    var delForm = document.createElement('div');
    delForm.className = 'delete-form';
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn btn-danger btn-sm';
    del.textContent = 'Delete';
    del.addEventListener('click', function () {
      if (!window.confirm('Delete this calculation?')) return;
      writeLocalHistory(readLocalHistory().filter(function (item) {
        return item.id !== r.id;
      }));
      localBindings.forEach(renderLocalHistory);
    });
    delForm.appendChild(del);

    card.appendChild(meta);
    card.appendChild(readings);
    card.appendChild(row);
    card.appendChild(delForm);
    return card;
  }

  function renderLocalHistory(binding) {
    var list = readLocalHistory();
    binding.listEl.innerHTML = '';

    if (list.length === 0) {
      if (binding.emptyEl) binding.emptyEl.hidden = false;
      if (binding.clearBtn) binding.clearBtn.hidden = true;
      return;
    }
    if (binding.emptyEl) binding.emptyEl.hidden = true;
    if (binding.clearBtn) binding.clearBtn.hidden = false;

    list.forEach(function (r) {
      binding.listEl.appendChild(makeLocalCard(r));
    });
  }

  function bindLocalHistory(listEl, emptyEl, clearBtn) {
    if (!listEl) return;
    var binding = { listEl: listEl, emptyEl: emptyEl, clearBtn: clearBtn };
    localBindings.push(binding);

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (!window.confirm('Clear all history? This cannot be undone.')) return;
        writeLocalHistory([]);
        localBindings.forEach(renderLocalHistory);
      });
    }

    renderLocalHistory(binding);
  }

  bindLocalHistory(
    document.getElementById('localHistoryList'),
    document.getElementById('localEmpty'),
    document.getElementById('clearLocalBtn')
  );
  bindLocalHistory(
    document.getElementById('landingLocalList'),
    document.getElementById('landingLocalEmpty'),
    document.getElementById('landingClearLocalBtn')
  );

  // ---- Public calculator ----------------------------------------------
  var form = document.getElementById('billForm');
  if (!form) return;

  var segments = document.querySelectorAll('.segment');
  var panels = document.querySelectorAll('.method-panel');
  var prevInput = document.getElementById('previous');
  var currInput = document.getElementById('current');
  var unitsInput = document.getElementById('units');
  var unitsPreview = document.getElementById('unitsPreview');
  var unitsPreviewValue = document.getElementById('unitsPreviewValue');
  var resetBtn = document.getElementById('resetBtn');
  var calcBtn = document.getElementById('calcBtn');
  var errorBox = document.getElementById('errorBox');
  var resultCard = document.getElementById('resultCard');
  var resTariff = document.getElementById('resTariff');
  var resUnits = document.getElementById('resUnits');
  var resCCCharges = document.getElementById('resCCCharges');
  var resTotalCurrent = document.getElementById('resTotalCurrent');
  var resCCSubsidy = document.getElementById('resCCSubsidy');
  var resNetCurrent = document.getElementById('resNetCurrent');
  var resNewUnits = document.getElementById('resNewUnits');
  var resNewSubsidy = document.getElementById('resNewSubsidy');
  var resNetAmount = document.getElementById('resNetAmount');
  var resSlabBody = document.getElementById('resSlabBody');
  var saveArea = document.getElementById('saveArea');
  var saveBtn = document.getElementById('saveBtn');
  var saveMsg = document.getElementById('saveMsg');
  var saveLocalBtn = document.getElementById('saveLocalBtn');
  var saveLocalMsg = document.getElementById('saveLocalMsg');

  var currentMethod = 'meter';
  var lastPayload = null;
  var lastData = null;

  function clearResult() {
    errorBox.hidden = true;
    resultCard.hidden = true;
    lastPayload = null;
    lastData = null;
    if (saveArea) saveArea.hidden = true;
    if (saveMsg) saveMsg.hidden = true;
    if (saveBtn) saveBtn.disabled = false;
    if (saveBtn) saveBtn.hidden = false;
    if (saveLocalMsg) saveLocalMsg.hidden = true;
    if (saveLocalBtn) saveLocalBtn.disabled = false;
    resSlabBody.innerHTML = '';
  }

  function updateUnitsPreview() {
    if (!unitsPreview || currentMethod !== 'meter') return;
    var prev = prevInput.value.trim();
    var curr = currInput.value.trim();
    var p = parseFloat(prev);
    var c = parseFloat(curr);
    if (prev === '' || curr === '' || !isFinite(p) || !isFinite(c) ||
        p < 0 || c < 0 || c < p) {
      unitsPreview.hidden = true;
      return;
    }
    unitsPreviewValue.textContent = (c - p).toFixed(2) + ' Units';
    unitsPreview.hidden = false;
  }

  function showError(message) {
    clearResult();
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function setMethod(name) {
    currentMethod = name;

    segments.forEach(function (segment) {
      var active = segment.getAttribute('data-method') === name;
      segment.classList.toggle('active', active);
      segment.setAttribute('aria-selected', active ? 'true' : 'false');
    });

    panels.forEach(function (panel) {
      var visible = panel.getAttribute('data-panel') === name;
      panel.hidden = !visible;
      panel.querySelectorAll('input').forEach(function (input) {
        input.disabled = !visible;
      });
    });

    clearResult();
    updateUnitsPreview();
  }

  segments.forEach(function (segment) {
    segment.addEventListener('click', function () {
      setMethod(segment.getAttribute('data-method'));
    });
  });

  prevInput.addEventListener('input', updateUnitsPreview);
  currInput.addEventListener('input', updateUnitsPreview);

  function buildSlabRows(slabs) {
    resSlabBody.innerHTML = '';

    if (!slabs || slabs.length === 0) {
      var none = document.createElement('tr');
      none.innerHTML = '<td colspan="5" class="breakdown-none">No slab charges apply.</td>';
      resSlabBody.appendChild(none);
      return;
    }

    slabs.forEach(function (s) {
      var tr = document.createElement('tr');
      [s.from, s.to, s.units, s.rate, s.amount].forEach(function (cell, i) {
        var td = document.createElement('td');
        td.textContent = cell;
        if (i >= 2) td.className = 'align-right';
        tr.appendChild(td);
      });
      resSlabBody.appendChild(tr);
    });
  }

  function renderResult(data) {
    lastData = data;
    resTariff.textContent = data.tariff;
    resUnits.textContent = data.units + ' Units';
    resCCCharges.textContent = data.cc_charge;
    resTotalCurrent.textContent = data.total_current_charges;
    resCCSubsidy.textContent = data.cc_subsidy;
    resNetCurrent.textContent = data.net_current_charges;
    if (resNewUnits) resNewUnits.textContent = data.new_subsidy_units;
    resNewSubsidy.textContent = data.cc_new_subsidy;
    resNetAmount.textContent = data.net_amount;
    buildSlabRows(data.slabs);
    if (saveArea) {
      saveArea.hidden = false;
      if (saveMsg) saveMsg.hidden = true;
    }
    resultCard.hidden = false;
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    clearResult();

    var payload = { method: currentMethod };

    if (currentMethod === 'meter') {
      var prev = prevInput.value.trim();
      var curr = currInput.value.trim();
      if (!prev || !curr) {
        showError('Please enter both meter readings.');
        return;
      }
      payload.previous = prev;
      payload.current = curr;
    } else {
      var units = unitsInput.value.trim();
      if (!units) {
        showError('Please enter the consumed units.');
        return;
      }
      payload.units = units;
    }

    calcBtn.disabled = true;
    calcBtn.textContent = 'Calculating…';

    fetch('/calculate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify(payload)
    })
      .then(function (response) {
        return response.json().then(function (data) {
          return { ok: response.ok, data: data };
        });
      })
      .then(function (res) {
        if (!res.ok) {
          showError(res.data.error || 'Something went wrong. Please try again.');
          return;
        }
        lastPayload = payload;
        renderResult(res.data);
      })
      .catch(function () {
        showError(
          'The calculation service is unavailable right now. ' +
          'Please check your connection and try again.'
        );
      })
      .finally(function () {
        calcBtn.disabled = false;
        calcBtn.textContent = 'Calculate Bill';
      });
  });

  if (saveBtn) {
    saveBtn.addEventListener('click', function () {
      if (!lastPayload) return;
      saveBtn.disabled = true;
      saveBtn.textContent = 'Saving…';

      fetch('/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(lastPayload)
      })
        .then(function (response) {
          return response.json().then(function (data) {
            return { ok: response.ok, data: data };
          });
        })
        .then(function (res) {
          if (!res.ok) {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Calculation';
            showError(res.data.error || 'Could not save the calculation.');
            return;
          }
          if (saveMsg) saveMsg.hidden = false;
          saveBtn.hidden = true;
        })
        .catch(function () {
          saveBtn.disabled = false;
          saveBtn.textContent = 'Save Calculation';
          showError('Could not reach the server. Please try again.');
        });
    });
  }

  // ---- Browser-local save (anonymous users) ---------------------------
  if (saveLocalBtn) {
    saveLocalBtn.addEventListener('click', function () {
      if (!lastPayload || !lastData) return;
      saveLocalBtn.disabled = true;

      var list = readLocalHistory();
      var record = {
        id: Date.now(),
        datetime: new Date().toISOString(),
        method: lastPayload.method,
        previous: lastPayload.method === 'meter' ? lastPayload.previous : null,
        current: lastPayload.method === 'meter' ? lastPayload.current : null,
        units: lastData.units,
        total: lastData.net_amount,
        category: lastData.tariff
      };
      list.unshift(record);

      if (!writeLocalHistory(list)) {
        saveLocalBtn.disabled = false;
        showError('Could not save on this device. Storage may be full or blocked.');
        return;
      }
      if (saveLocalMsg) saveLocalMsg.hidden = false;
      saveLocalBtn.hidden = true;
      localBindings.forEach(renderLocalHistory);
    });
  }
})();