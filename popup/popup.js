// Popup script for Agent extension

const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const promptInput = document.getElementById('promptInput');
const connectBtn = document.getElementById('connectBtn');
const sendBtn = document.getElementById('sendBtn');
const logEntries = document.getElementById('logEntries');

let isConnected = false;

// Update connection status UI
function updateStatus(connected) {
  isConnected = connected;
  statusDot.className = `status-dot ${connected ? 'connected' : 'disconnected'}`;
  statusText.textContent = connected ? 'Connected' : 'Disconnected';
  sendBtn.disabled = !connected || !promptInput.value.trim();
  connectBtn.textContent = connected ? 'Reconnect' : 'Connect';
}

// Add log entry
function addLog(message, type = 'normal') {
  const time = new Date().toLocaleTimeString('en-US', { hour12: false });
  const entry = document.createElement('div');
  entry.className = `log-entry ${type}`;
  entry.innerHTML = `<span class="time">${time}</span>${message}`;
  logEntries.insertBefore(entry, logEntries.firstChild);

  // Keep only last 50 entries
  while (logEntries.children.length > 50) {
    logEntries.removeChild(logEntries.lastChild);
  }
}

// Connect to agent
connectBtn.addEventListener('click', () => {
  addLog('Connecting to agent server...');
  chrome.runtime.sendMessage({ type: 'connect' }, (response) => {
    if (response && response.status === 'connecting') {
      addLog('Connection initiated');
    }
  });
});

// Send prompt
sendBtn.addEventListener('click', () => {
  const prompt = promptInput.value.trim();
  if (!prompt) return;

  addLog(`Sent: "${prompt.substring(0, 50)}${prompt.length > 50 ? '...' : ''}"`, 'success');

  chrome.runtime.sendMessage({
    type: 'send_prompt',
    prompt: prompt
  }, (response) => {
    if (response && response.status === 'sent') {
      addLog('Prompt sent to agent');
    }
  });
});

// Enable/disable send button based on input
promptInput.addEventListener('input', () => {
  sendBtn.disabled = !isConnected || !promptInput.value.trim();
});

// Listen for messages from background
chrome.runtime.onMessage.addListener((message) => {
  if (message.type === 'ws_status') {
    updateStatus(message.connected);
    addLog(
      message.connected ? 'Connected to agent' : 'Disconnected from agent',
      message.connected ? 'success' : 'error'
    );
  } else if (message.type === 'tool_execution') {
    addLog(`Executing: ${message.tool}`, 'normal');
  } else if (message.type === 'agent_message') {
    addLog(`Agent: ${message.content}`, 'normal');
  }
});

// Initialize
updateStatus(false);
addLog('Extension loaded');
