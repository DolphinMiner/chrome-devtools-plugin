# Browser Automation Extension

A Chrome extension that enables automated browser interactions through the Chrome DevTools Protocol. It serves as a bridge between AI agents and the browser, allowing agents to control web pages programmatically.

## Overview

This extension acts as a tool executor for AI agent backends. The agent sends commands via WebSocket, and the extension executes corresponding browser automation tools. This enables:

- **Web scraping and data extraction**
- **Automated testing and QA**
- **Form filling and data entry**
- **UI interaction automation**
- **Performance monitoring**
- **Any web-based workflow automation**

## Features

- **WebSocket Communication**: Bidirectional communication with agent backends
- **26 DevTools Tools**: Comprehensive browser automation capabilities
- **Accessibility-based Element Selection**: Uses accessibility tree for reliable element targeting
- **Real-time Activity Logging**: Monitor all automation activities through the popup interface
- **Auto-reconnection**: Automatically reconnects to agent server when disconnected

## Installation

1. Open Chrome and navigate to `chrome://extensions/`
2. Enable "Developer mode" (toggle in top right)
3. Click "Load unpacked" and select the `chrome-extension` directory
4. The extension icon will appear in your browser toolbar

## Usage

1. Click the extension icon in the toolbar
2. Click "Connect" to establish connection with the agent server (default: `ws://localhost:8765`)
3. Once connected, you can:
   - Enter a task prompt and click "Send" to trigger agent workflows
   - Or let the agent backend send tool commands directly
4. Monitor the activity log for execution status

## Supported Tools

### Input Tools
- **click** - Click or double-click on elements
- **hover** - Hover over elements
- **fill** - Fill text inputs, textareas, and select elements
- **fill_form** - Fill multiple form fields at once
- **drag** - Drag and drop between elements
- **press_key** - Press keyboard keys (supports modifiers)
- **handle_dialog** - Accept or dismiss JavaScript dialogs
- **upload_file** - Upload files to file input elements

### Navigation Tools
- **list_pages** - List all open browser tabs
- **select_page** - Switch to a specific tab
- **close_page** - Close a tab
- **new_page** - Create a new tab with a URL
- **navigate_page** - Navigate, go back/forward, or reload
- **wait_for** - Wait for specific text to appear

### Emulation Tools
- **emulate** - Set CPU throttling and network conditions
- **resize_page** - Set viewport dimensions

### Performance Tools
- **performance_start_trace** - Start performance tracing
- **performance_stop_trace** - Stop performance tracing
- **performance_analyze_insight** - Analyze performance insights

### Network Tools
- **list_network_requests** - List captured network requests
- **get_network_request** - Get details of a specific request

### Debugging Tools
- **evaluate_script** - Execute JavaScript in page context
- **list_console_messages** - List console messages
- **get_console_message** - Get specific console message details
- **take_screenshot** - Capture page or element screenshots
- **take_snapshot** - Get accessibility tree snapshot for element targeting

## Permissions

The extension requires the following permissions:
- `debugger` - Access Chrome DevTools Protocol
- `tabs` - Manage browser tabs
- `activeTab` - Access current tab
- `storage` - Store extension data
- `scripting` - Execute scripts in pages
- `<all_urls>` - Access all web pages

## Architecture

```
chrome-extension/
├── manifest.json          # Extension configuration
├── src/
│   └── background.js      # Service worker with DevToolsController
└── popup/
    ├── popup.html         # Extension popup UI
    └── popup.js           # Popup interaction logic
```

## Agent Server Integration

The extension expects a WebSocket server running at `ws://localhost:8765`. The server should:

1. Send tool calls in format:
```json
{
  "type": "tool_call",
  "id": "unique-id",
  "tool": "tool_name",
  "params": { ... }
}
```

2. Receive tool results in format:
```json
{
  "type": "tool_result",
  "id": "unique-id",
  "result": { ... }
}
```

## Notes

- Cannot automate `chrome://`, `chrome-extension://`, or `about:` pages
- Auto-reconnects to agent server every 3 seconds when disconnected
- Element UIDs are generated from accessibility tree snapshots and are valid until the next snapshot

## License

MIT
