const statusEl = document.getElementById('status');
const stopBtn = document.getElementById('stopBtn');

function render(state) {
  if (!state) {
    statusEl.textContent = 'Idle';
    stopBtn.disabled = true;
    return;
  }
  statusEl.textContent = `${state.statusText} (${state.completed}/${state.total})`;
  stopBtn.disabled = !state.running;
}

chrome.runtime.sendMessage({ type: 'GET_QUEUE_STATUS' }, render);
setInterval(() => {
  chrome.runtime.sendMessage({ type: 'GET_QUEUE_STATUS' }, render);
}, 1000);

stopBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'STOP_CANCEL_QUEUE' });
});
