// Content script injected on localhost to bridge the React app and the extension background worker.

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || msg.source !== 'ig-tracker-app') return;

  if (msg.type === 'IG_EXT_PING') {
    window.postMessage(
      { source: 'ig-tracker-ext', type: 'IG_EXT_PONG', version: '1.0.0' },
      '*'
    );
    return;
  }

  if (msg.type === 'IG_EXT_START_CANCEL') {
    chrome.runtime.sendMessage(
      {
        type: 'START_CANCEL_QUEUE',
        usernames: msg.usernames || [],
        rateLimitMode: msg.rateLimitMode || 'safe',
      },
      (response) => {
        if (chrome.runtime.lastError) {
          window.postMessage(
            {
              source: 'ig-tracker-ext',
              type: 'IG_EXT_ERROR',
              error: chrome.runtime.lastError.message,
            },
            '*'
          );
          return;
        }
        window.postMessage(
          { source: 'ig-tracker-ext', type: 'IG_EXT_ACK', response },
          '*'
        );
      }
    );
  }

  if (msg.type === 'IG_EXT_STOP_CANCEL') {
    chrome.runtime.sendMessage({ type: 'STOP_CANCEL_QUEUE' });
  }

  if (msg.type === 'IG_EXT_GET_STATUS') {
    chrome.runtime.sendMessage({ type: 'GET_QUEUE_STATUS' }, (state) => {
      if (!chrome.runtime.lastError && state) {
        window.postMessage(
          { source: 'ig-tracker-ext', type: 'IG_EXT_STATUS', state },
          '*'
        );
      }
    });
  }
});

// Forward progress updates from background.js to the React app
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'QUEUE_UPDATE') {
    window.postMessage(
      {
        source: 'ig-tracker-ext',
        type: 'IG_EXT_STATUS',
        state: message.state,
      },
      '*'
    );
  }
});

// Announce extension presence on load
window.postMessage(
  { source: 'ig-tracker-ext', type: 'IG_EXT_PONG', version: '1.0.0' },
  '*'
);
