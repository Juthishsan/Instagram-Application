const RATE_LIMITS = {
  safe: {
    minDelayMs: 10000,
    maxDelayMs: 15000,
    batchSize: 10,
    cooldownMinMs: 45000,
    cooldownMaxMs: 60000,
  },
  moderate: {
    minDelayMs: 6000,
    maxDelayMs: 10000,
    batchSize: 10,
    cooldownMinMs: 30000,
    cooldownMaxMs: 40000,
  },
};

let queueState = {
  running: false,
  pausedReason: null, // 'stopped' | 'auth_required' | 'rate_limited' | null
  total: 0,
  completed: 0,
  cancelled: [],
  skipped: [],
  failed: [],
  currentUsername: null,
  statusText: 'Idle',
};

let shouldStop = false;
let workerTabId = null;

function randomBetween(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

async function interruptibleSleep(ms) {
  const step = 500;
  let elapsed = 0;
  while (elapsed < ms) {
    if (shouldStop) return false;
    await new Promise((r) => setTimeout(r, Math.min(step, ms - elapsed)));
    elapsed += step;
  }
  return !shouldStop;
}

async function broadcastState() {
  try {
    await chrome.storage.local.set({ queueState });
    const tabs = await chrome.tabs.query({
      url: [
        'http://localhost/*',
        'http://127.0.0.1/*',
        'https://juthishsan.github.io/*',
      ],
    });
    for (const tab of tabs) {
      if (tab.id) {
        chrome.tabs.sendMessage(tab.id, {
          type: 'QUEUE_UPDATE',
          state: queueState,
        }).catch(() => {});
      }
    }
  } catch {
    // Ignore tab messaging errors
  }
}

function waitForTabLoad(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }, timeoutMs);

    const listener = (updatedTabId, info) => {
      if (updatedTabId === tabId && info.status === 'complete') {
        if (!done) {
          done = true;
          clearTimeout(timer);
          chrome.tabs.onUpdated.removeListener(listener);
          resolve();
        }
      }
    };

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function getOrCreateWorkerTab(url) {
  if (workerTabId !== null) {
    try {
      const existing = await chrome.tabs.get(workerTabId);
      if (existing) {
        await chrome.tabs.update(workerTabId, { url, active: false });
        return workerTabId;
      }
    } catch {
      workerTabId = null;
    }
  }
  const tab = await chrome.tabs.create({ url, active: false });
  workerTabId = tab.id;
  return workerTabId;
}

/**
 * Executed inside the instagram.com profile tab.
 * Finds the "Requested" button, clicks it, and confirms "Unfollow" / "Cancel Request".
 */
async function cancelRequestInPage() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  if (window.location.pathname.includes('/accounts/login')) {
    return { status: 'auth_required', reason: 'Not logged into Instagram' };
  }

  const checkBlocked = () => {
    const bodyText = (document.body?.innerText || '').toLowerCase();
    return (
      bodyText.includes('try again later') ||
      bodyText.includes('action blocked') ||
      bodyText.includes('we restrict certain activity')
    );
  };

  if (checkBlocked()) {
    return { status: 'rate_limited', reason: 'Instagram rate-limit detected' };
  }

  const findButtonByText = (labels) => {
    const buttons = Array.from(document.querySelectorAll('button, div[role="button"]'));
    return buttons.find((btn) => {
      const txt = (btn.innerText || btn.textContent || '').trim().toLowerCase();
      return labels.includes(txt);
    });
  };

  // Wait up to 6s for SPA profile buttons to render
  let requestedBtn = null;
  for (let i = 0; i < 12; i++) {
    requestedBtn = findButtonByText(['requested']);
    if (requestedBtn) break;
    if (findButtonByText(['follow', 'follow back', 'following'])) {
      return { status: 'skipped', reason: 'Profile is not in Requested state' };
    }
    await sleep(500);
  }

  if (!requestedBtn) {
    if (checkBlocked()) {
      return { status: 'rate_limited', reason: 'Instagram rate-limit detected' };
    }
    return { status: 'skipped', reason: 'Requested button not found' };
  }

  requestedBtn.click();

  // Wait up to 3.5s for confirmation modal ("Unfollow" or "Cancel Request")
  let confirmBtn = null;
  for (let i = 0; i < 14; i++) {
    await sleep(250);
    confirmBtn = findButtonByText(['unfollow', 'cancel request']);
    if (confirmBtn) break;
  }

  if (confirmBtn) {
    confirmBtn.click();
    await sleep(1200);
  }

  if (checkBlocked()) {
    return { status: 'rate_limited', reason: 'Instagram rate-limit detected' };
  }

  const stillRequested = findButtonByText(['requested']);
  if (stillRequested) {
    return { status: 'failed', reason: 'Button remained Requested' };
  }

  return { status: 'cancelled' };
}

async function processQueue(usernames, rateLimitMode) {
  const cfg = RATE_LIMITS[rateLimitMode] || RATE_LIMITS.safe;
  shouldStop = false;

  queueState = {
    running: true,
    pausedReason: null,
    total: usernames.length,
    completed: 0,
    cancelled: [],
    skipped: [],
    failed: [],
    currentUsername: null,
    statusText: `Starting queue for ${usernames.length} profile(s)...`,
  };
  await broadcastState();

  let cancelledInBatch = 0;

  for (let i = 0; i < usernames.length; i++) {
    if (shouldStop) {
      queueState.pausedReason = 'stopped';
      queueState.statusText = 'Stopped by user.';
      break;
    }

    const username = usernames[i];
    queueState.currentUsername = username;
    queueState.statusText = `Opening @${username} (${i + 1}/${usernames.length})...`;
    await broadcastState();

    try {
      const profileUrl = `https://www.instagram.com/${encodeURIComponent(username)}/`;
      const tabId = await getOrCreateWorkerTab(profileUrl);
      await waitForTabLoad(tabId);
      await interruptibleSleep(1500);

      if (shouldStop) {
        queueState.pausedReason = 'stopped';
        queueState.statusText = 'Stopped by user.';
        break;
      }

      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId },
        func: cancelRequestInPage,
      });

      if (result?.status === 'auth_required') {
        queueState.pausedReason = 'auth_required';
        queueState.statusText = 'Please log into Instagram in this browser, then retry.';
        break;
      }

      if (result?.status === 'rate_limited') {
        queueState.pausedReason = 'rate_limited';
        queueState.statusText =
          'Instagram rate limit detected. Automatically paused to protect your account.';
        break;
      }

      if (result?.status === 'cancelled') {
        queueState.cancelled.push(username);
        cancelledInBatch++;
      } else if (result?.status === 'skipped') {
        queueState.skipped.push(username);
      } else {
        queueState.failed.push(username);
      }
    } catch (err) {
      queueState.failed.push(username);
    }

    queueState.completed = i + 1;

    // Rate-limit delay before next profile
    if (i < usernames.length - 1 && !shouldStop) {
      if (cancelledInBatch > 0 && cancelledInBatch % cfg.batchSize === 0) {
        const cooldownMs = randomBetween(cfg.cooldownMinMs, cfg.cooldownMaxMs);
        queueState.statusText = `Batch cooldown (${Math.round(
          cooldownMs / 1000
        )}s) to avoid Instagram rate limits...`;
        await broadcastState();
        const ok = await interruptibleSleep(cooldownMs);
        if (!ok) {
          queueState.pausedReason = 'stopped';
          queueState.statusText = 'Stopped by user.';
          break;
        }
      } else {
        const delayMs = randomBetween(cfg.minDelayMs, cfg.maxDelayMs);
        queueState.statusText = `Waiting ${Math.round(
          delayMs / 1000
        )}s before next profile...`;
        await broadcastState();
        const ok = await interruptibleSleep(delayMs);
        if (!ok) {
          queueState.pausedReason = 'stopped';
          queueState.statusText = 'Stopped by user.';
          break;
        }
      }
    }
  }

  if (!queueState.pausedReason) {
    queueState.statusText = `Finished: ${queueState.cancelled.length} cancelled, ${queueState.skipped.length} skipped, ${queueState.failed.length} failed.`;
  }

  queueState.running = false;
  queueState.currentUsername = null;
  await broadcastState();
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'START_CANCEL_QUEUE') {
    if (queueState.running) {
      sendResponse({ ok: false, error: 'A cancellation queue is already running.' });
      return true;
    }
    const usernames = Array.isArray(message.usernames) ? message.usernames : [];
    if (usernames.length === 0) {
      sendResponse({ ok: false, error: 'No usernames provided.' });
      return true;
    }
    processQueue(usernames, message.rateLimitMode || 'safe');
    sendResponse({ ok: true, started: usernames.length });
    return true;
  }

  if (message?.type === 'STOP_CANCEL_QUEUE') {
    shouldStop = true;
    sendResponse({ ok: true });
    return true;
  }

  if (message?.type === 'GET_QUEUE_STATUS') {
    sendResponse(queueState);
    return true;
  }
});
