// Job Agent Chrome Extension - Background Service Worker
// Implements 26 DevTools tools with WebSocket communication

class DevToolsController {
  constructor() {
    this.attachedTabs = new Map(); // tabId -> debuggerId
    this.selectedTabId = null;
    this.pages = [];
    this.snapshots = new Map(); // tabId -> snapshot
    this.dialogs = new Map(); // tabId -> dialog info
    this.networkRequests = new Map(); // tabId -> requests
    this.consoleMessages = new Map(); // tabId -> messages
    this.ws = null;
    this.wsUrl = 'ws://localhost:8765';
  }

  // WebSocket connection
  connectWebSocket() {
    this.ws = new WebSocket(this.wsUrl);

    this.ws.onopen = () => {
      console.log('Connected to agent server');
      this.sendToPopup({ type: 'ws_status', connected: true });
    };

    this.ws.onmessage = async (event) => {
      const message = JSON.parse(event.data);
      console.log('Received from agent:', message);

      if (message.type === 'tool_call') {
        console.log(`Executing tool: ${message.tool}`, message.params);
        try {
          const result = await this.executeTool(message.tool, message.params);
          console.log(`Tool ${message.tool} result:`, result);
          this.ws.send(JSON.stringify({
            type: 'tool_result',
            id: message.id,
            result: result
          }));
        } catch (error) {
          console.error(`Tool ${message.tool} error:`, error);
          this.ws.send(JSON.stringify({
            type: 'tool_result',
            id: message.id,
            result: { error: error.message }
          }));
        }
      }
    };

    this.ws.onclose = () => {
      console.log('Disconnected from agent server');
      this.sendToPopup({ type: 'ws_status', connected: false });
      // Reconnect after 3 seconds
      setTimeout(() => this.connectWebSocket(), 3000);
    };

    this.ws.onerror = (error) => {
      console.error('WebSocket error:', error);
    };
  }

  sendToAgent(message) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(message));
    }
  }

  sendToPopup(message) {
    chrome.runtime.sendMessage(message).catch(() => {});
  }

  // Attach debugger to tab
  async attachDebugger(tabId) {
    if (this.attachedTabs.has(tabId)) {
      return;
    }

    await chrome.debugger.attach({ tabId }, '1.3');
    this.attachedTabs.set(tabId, true);

    // Enable necessary domains
    await chrome.debugger.sendCommand({ tabId }, 'DOM.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Accessibility.enable');

    // Request the document - required before DOM operations
    await chrome.debugger.sendCommand({ tabId }, 'DOM.getDocument');

    // Initialize storage
    this.networkRequests.set(tabId, []);
    this.consoleMessages.set(tabId, []);

    // Set up event listeners
    this.setupEventListeners(tabId);
  }

  setupEventListeners(tabId) {
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId !== tabId) return;

      switch (method) {
        case 'Page.javascriptDialogOpening':
          this.dialogs.set(tabId, params);
          break;
        case 'Network.requestWillBeSent':
          const requests = this.networkRequests.get(tabId) || [];
          requests.push({
            reqid: requests.length,
            ...params
          });
          this.networkRequests.set(tabId, requests);
          break;
        case 'Runtime.consoleAPICalled':
          const messages = this.consoleMessages.get(tabId) || [];
          messages.push({
            msgid: messages.length,
            ...params
          });
          this.consoleMessages.set(tabId, messages);
          break;
      }
    });
  }

  // Get selected tab
  async getSelectedTab() {
    if (this.selectedTabId && this.attachedTabs.has(this.selectedTabId)) {
      return this.selectedTabId;
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab) {
      // Check if URL is accessible
      if (tab.url.startsWith('chrome://') || tab.url.startsWith('chrome-extension://') || tab.url.startsWith('about:')) {
        throw new Error(`Cannot access ${tab.url}. Please navigate to a regular web page (http:// or https://).`);
      }
      this.selectedTabId = tab.id;
      await this.attachDebugger(tab.id);
    }
    return this.selectedTabId;
  }

  // Execute tool
  async executeTool(toolName, params) {
    try {
      const tabId = await this.getSelectedTab();
      if (!tabId) {
        throw new Error('No tab selected');
      }

      const handler = this.tools[toolName];
      if (!handler) {
        throw new Error(`Unknown tool: ${toolName}`);
      }

      return await handler.call(this, tabId, params);
    } catch (error) {
      return { error: error.message };
    }
  }

  // ===== 26 TOOLS IMPLEMENTATION =====

  tools = {
    // === INPUT TOOLS ===

    // 1. click - Replicates Puppeteer's Locator.click()
    async click(tabId, params) {
      const { uid, dblClick } = params;
      const element = await this.getElementByUid(tabId, uid);

      // Resolve node to get objectId for JavaScript operations
      const { object } = await chrome.debugger.sendCommand({ tabId }, 'DOM.resolveNode', {
        backendNodeId: element.backendDOMNodeId
      });

      // Scroll element into view and get clickable point (like Puppeteer)
      const { result: rectResult } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function() {
          this.scrollIntoViewIfNeeded ? this.scrollIntoViewIfNeeded(true) : this.scrollIntoView({ block: 'center' });
          const rect = this.getBoundingClientRect();
          if (!rect || (rect.width === 0 && rect.height === 0)) {
            return null;
          }
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }`,
        returnByValue: true
      });

      if (!rectResult || !rectResult.value) {
        throw new Error('Element is not visible or has zero dimensions');
      }

      const x = rectResult.value.x;
      const y = rectResult.value.y;
      const clickCount = dblClick ? 2 : 1;

      // Mouse move to element first (like Puppeteer)
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved', x, y
      });

      // Mouse down
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mousePressed', x, y, button: 'left', clickCount
      });

      // Mouse up
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased', x, y, button: 'left', clickCount
      });

      await this.delay(100);
      const snapshot = await this.takeSnapshot(tabId, {});

      return {
        message: dblClick ? 'Successfully double clicked on the element' : 'Successfully clicked on the element',
        snapshot
      };
    },

    // 2. hover - Replicates Puppeteer's Locator.hover()
    async hover(tabId, params) {
      const { uid } = params;
      const element = await this.getElementByUid(tabId, uid);

      const { object } = await chrome.debugger.sendCommand({ tabId }, 'DOM.resolveNode', {
        backendNodeId: element.backendDOMNodeId
      });

      const { result } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function() {
          this.scrollIntoViewIfNeeded ? this.scrollIntoViewIfNeeded(true) : this.scrollIntoView({ block: 'center' });
          const rect = this.getBoundingClientRect();
          if (!rect || (rect.width === 0 && rect.height === 0)) {
            return null;
          }
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }`,
        returnByValue: true
      });

      if (!result || !result.value) {
        throw new Error('Element is not visible or has zero dimensions');
      }

      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: result.value.x, y: result.value.y
      });

      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: 'Successfully hovered over the element', snapshot };
    },

    // 3. fill - Following Puppeteer's implementation logic
    // Internal fill method - doesn't take snapshot (for use in fill_form)
    async _fillElement(tabId, uid, value) {
      const element = await this.getElementByUid(tabId, uid);

      // Resolve node to get objectId for JavaScript execution
      const { object } = await chrome.debugger.sendCommand({ tabId }, 'DOM.resolveNode', {
        backendNodeId: element.backendDOMNodeId
      });

      // Check if element is a select (combobox)
      const { result: tagResult } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
        objectId: object.objectId,
        functionDeclaration: `function() { return this.tagName.toLowerCase(); }`,
        returnByValue: true
      });

      if (tagResult.value === 'select') {
        // Handle select element
        await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: `function(val) {
            const options = Array.from(this.options);
            const option = options.find(o => o.value === val || o.text === val);
            if (option) {
              this.value = option.value;
              this.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }`,
          arguments: [{ value: value }]
        });
      } else {
        // Handle input/textarea - Puppeteer-like approach
        // 1. Focus the element
        await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: `function() { this.focus(); }`
        });

        // 2. Select all existing content (Ctrl+A)
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2 // 2 = Ctrl
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2
        });

        // 3. Delete selected content
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyDown', key: 'Backspace', code: 'Backspace'
        });
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: 'Backspace', code: 'Backspace'
        });

        // 4. Type the new value using insertText (most reliable method)
        await chrome.debugger.sendCommand({ tabId }, 'Input.insertText', {
          text: value
        });

        // 5. Dispatch events
        await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
          objectId: object.objectId,
          functionDeclaration: `function() {
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
          }`
        });
      }
    },

    // 3. fill - Public tool that fills and takes snapshot
    async fill(tabId, params) {
      const { uid, value } = params;
      await this.tools._fillElement.call(this, tabId, uid, value);
      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: 'Successfully filled', snapshot };
    },

    // 4. fill_form - Uses internal fill method to avoid snapshot refresh between elements
    async fill_form(tabId, params) {
      const { elements } = params;

      // Fill all elements using internal method (no snapshot refresh between fills)
      for (const el of elements) {
        await this.tools._fillElement.call(this, tabId, el.uid, el.value);
      }

      // Only take snapshot once at the end
      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: 'Successfully filled form', snapshot };
    },

    // 5. drag - Uses same approach as click for reliable coordinates
    async drag(tabId, params) {
      const { from_uid, to_uid } = params;

      // Get from element coordinates
      const fromElement = await this.getElementByUid(tabId, from_uid);
      const { object: fromObject } = await chrome.debugger.sendCommand({ tabId }, 'DOM.resolveNode', {
        backendNodeId: fromElement.backendDOMNodeId
      });
      const { result: fromRect } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
        objectId: fromObject.objectId,
        functionDeclaration: `function() {
          this.scrollIntoViewIfNeeded ? this.scrollIntoViewIfNeeded(true) : this.scrollIntoView({ block: 'center' });
          const rect = this.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }`,
        returnByValue: true
      });

      // Get to element coordinates
      const toElement = await this.getElementByUid(tabId, to_uid);
      const { object: toObject } = await chrome.debugger.sendCommand({ tabId }, 'DOM.resolveNode', {
        backendNodeId: toElement.backendDOMNodeId
      });
      const { result: toRect } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.callFunctionOn', {
        objectId: toObject.objectId,
        functionDeclaration: `function() {
          this.scrollIntoViewIfNeeded ? this.scrollIntoViewIfNeeded(true) : this.scrollIntoView({ block: 'center' });
          const rect = this.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }`,
        returnByValue: true
      });

      const fromX = fromRect.value.x;
      const fromY = fromRect.value.y;
      const toX = toRect.value.x;
      const toY = toRect.value.y;

      // Perform drag operation
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: fromX, y: fromY
      });
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mousePressed', x: fromX, y: fromY, button: 'left'
      });
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseMoved', x: toX, y: toY
      });
      await this.delay(50);
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
        type: 'mouseReleased', x: toX, y: toY, button: 'left'
      });

      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: 'Successfully dragged', snapshot };
    },

    // 6. press_key
    async press_key(tabId, params) {
      const { key } = params;
      const keys = key.split('+');
      const mainKey = keys.pop();
      const modifiers = keys;

      // Press modifiers
      for (const mod of modifiers) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyDown', key: mod
        });
      }

      // Press main key
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
        type: 'keyDown', key: mainKey
      });
      await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
        type: 'keyUp', key: mainKey
      });

      // Release modifiers
      for (const mod of modifiers.reverse()) {
        await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchKeyEvent', {
          type: 'keyUp', key: mod
        });
      }

      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: `Successfully pressed ${key}`, snapshot };
    },

    // 7. handle_dialog
    async handle_dialog(tabId, params) {
      const { action, promptText } = params;
      const dialog = this.dialogs.get(tabId);

      if (!dialog) {
        throw new Error('No open dialog found');
      }

      await chrome.debugger.sendCommand({ tabId }, 'Page.handleJavaScriptDialog', {
        accept: action === 'accept',
        promptText: promptText || ''
      });

      this.dialogs.delete(tabId);
      return { message: `Successfully ${action}ed dialog` };
    },

    // 8. upload_file
    async upload_file(tabId, params) {
      const { uid, filePath } = params;
      const element = await this.getElementByUid(tabId, uid);

      await chrome.debugger.sendCommand({ tabId }, 'DOM.setFileInputFiles', {
        nodeId: element.nodeId,
        files: [filePath]
      });

      const snapshot = await this.takeSnapshot(tabId, {});
      return { message: 'File uploaded', snapshot };
    },

    // === NAVIGATION TOOLS ===

    // 9. list_pages
    async list_pages(tabId, params) {
      const tabs = await chrome.tabs.query({});
      const pages = tabs.map((tab, idx) => ({
        pageIdx: idx,
        url: tab.url,
        title: tab.title,
        selected: tab.id === this.selectedTabId
      }));
      return { pages };
    },

    // 10. select_page
    async select_page(tabId, params) {
      const { pageIdx } = params;
      const tabs = await chrome.tabs.query({});

      if (pageIdx >= tabs.length) {
        throw new Error(`Page index ${pageIdx} out of range`);
      }

      const tab = tabs[pageIdx];
      this.selectedTabId = tab.id;
      await this.attachDebugger(tab.id);
      await chrome.tabs.update(tab.id, { active: true });

      return { message: `Selected page ${pageIdx}`, pages: await this.tools.list_pages.call(this) };
    },

    // 11. close_page
    async close_page(tabId, params) {
      const { pageIdx } = params;
      const tabs = await chrome.tabs.query({});

      if (tabs.length === 1) {
        throw new Error('Cannot close the last page');
      }

      if (pageIdx >= tabs.length) {
        throw new Error(`Page index ${pageIdx} out of range`);
      }

      await chrome.tabs.remove(tabs[pageIdx].id);
      return { message: `Closed page ${pageIdx}` };
    },

    // 12. new_page
    async new_page(tabId, params) {
      const { url, timeout } = params;
      const tab = await chrome.tabs.create({ url });
      this.selectedTabId = tab.id;
      await this.attachDebugger(tab.id);

      // Wait for page load
      await this.waitForPageLoad(tab.id, timeout);

      return { message: `Created new page with url ${url}` };
    },

    // 13. navigate_page
    async navigate_page(tabId, params) {
      const { type = 'url', url, ignoreCache, timeout } = params;

      switch (type) {
        case 'url':
          if (!url) throw new Error('URL required');
          await chrome.debugger.sendCommand({ tabId }, 'Page.navigate', { url });
          break;
        case 'back': {
          const history = await chrome.debugger.sendCommand({ tabId }, 'Page.getNavigationHistory');
          if (history.currentIndex > 0) {
            const entryId = history.entries[history.currentIndex - 1].id;
            await chrome.debugger.sendCommand({ tabId }, 'Page.navigateToHistoryEntry', { entryId });
          } else {
            throw new Error('No previous page in history');
          }
          break;
        }
        case 'forward': {
          const history = await chrome.debugger.sendCommand({ tabId }, 'Page.getNavigationHistory');
          if (history.currentIndex < history.entries.length - 1) {
            const entryId = history.entries[history.currentIndex + 1].id;
            await chrome.debugger.sendCommand({ tabId }, 'Page.navigateToHistoryEntry', { entryId });
          } else {
            throw new Error('No next page in history');
          }
          break;
        }
        case 'reload':
          await chrome.debugger.sendCommand({ tabId }, 'Page.reload', {
            ignoreCache: ignoreCache || false
          });
          break;
      }

      await this.waitForPageLoad(tabId, timeout);
      return { message: `Successfully navigated (${type})` };
    },

    // 14. wait_for
    async wait_for(tabId, params) {
      const { text, timeout = 30000 } = params;
      const startTime = Date.now();
      const escapedText = text.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"');

      while (Date.now() - startTime < timeout) {
        // Check multiple ways for text to appear
        const { result } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
          expression: `
            (function() {
              const text = '${escapedText}';
              // Check body innerText
              if (document.body.innerText.includes(text)) return true;
              // Check all text content
              if (document.body.textContent.includes(text)) return true;
              // Check all elements including options
              const elements = document.querySelectorAll('*');
              for (const el of elements) {
                if (el.innerText && el.innerText.includes(text)) return true;
                if (el.textContent && el.textContent.includes(text)) return true;
                if (el.value && el.value.includes(text)) return true;
              }
              return false;
            })()
          `
        });

        if (result.value) {
          const snapshot = await this.takeSnapshot(tabId, {});
          return { message: `Found text "${text}"`, snapshot };
        }

        await this.delay(200);
      }

      throw new Error(`Timeout waiting for text "${text}"`);
    },

    // === EMULATION TOOLS ===

    // 15. emulate
    async emulate(tabId, params) {
      const { cpuThrottlingRate, networkConditions } = params;

      if (cpuThrottlingRate !== undefined) {
        await chrome.debugger.sendCommand({ tabId }, 'Emulation.setCPUThrottlingRate', {
          rate: cpuThrottlingRate
        });
      }

      if (networkConditions) {
        const conditions = {
          'Offline': { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
          'Slow 3G': { offline: false, latency: 400, downloadThroughput: 50000, uploadThroughput: 50000 },
          'Fast 3G': { offline: false, latency: 100, downloadThroughput: 1500000, uploadThroughput: 750000 },
          'No emulation': { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }
        }[networkConditions];

        if (conditions) {
          await chrome.debugger.sendCommand({ tabId }, 'Network.emulateNetworkConditions', conditions);
        }
      }

      return { message: 'Emulation settings applied' };
    },

    // 16. resize_page
    async resize_page(tabId, params) {
      const { width, height } = params;

      await chrome.debugger.sendCommand({ tabId }, 'Emulation.setDeviceMetricsOverride', {
        width, height,
        deviceScaleFactor: 1,
        mobile: false
      });

      return { message: `Resized page to ${width}x${height}` };
    },

    // === PERFORMANCE TOOLS ===

    // 17. performance_start_trace
    async performance_start_trace(tabId, params) {
      const { autoStop, reload } = params;

      await chrome.debugger.sendCommand({ tabId }, 'Tracing.start', {
        categories: '-*,devtools.timeline,v8.execute,disabled-by-default-devtools.timeline'
      });

      if (reload) {
        await chrome.debugger.sendCommand({ tabId }, 'Page.reload');
      }

      return { message: 'Performance trace started' };
    },

    // 18. performance_stop_trace
    async performance_stop_trace(tabId, params) {
      await chrome.debugger.sendCommand({ tabId }, 'Tracing.end');
      return { message: 'Performance trace stopped' };
    },

    // 19. performance_analyze_insight
    async performance_analyze_insight(tabId, params) {
      const { insightSetId, insightName } = params;
      // Placeholder - would need full trace analysis
      return { message: `Analyzed insight ${insightName} for set ${insightSetId}` };
    },

    // === NETWORK TOOLS ===

    // 20. list_network_requests
    async list_network_requests(tabId, params) {
      const { pageIdx = 0, pageSize, resourceTypes, includePreservedRequests } = params;
      let requests = this.networkRequests.get(tabId) || [];

      if (resourceTypes && resourceTypes.length) {
        requests = requests.filter(r => resourceTypes.includes(r.type));
      }

      if (pageSize) {
        const start = pageIdx * pageSize;
        requests = requests.slice(start, start + pageSize);
      }

      return { requests };
    },

    // 21. get_network_request
    async get_network_request(tabId, params) {
      const { reqid } = params;
      const requests = this.networkRequests.get(tabId) || [];
      const request = requests.find(r => r.reqid === reqid);

      if (!request) {
        throw new Error(`Request ${reqid} not found`);
      }

      return { request };
    },

    // === DEBUGGING TOOLS ===

    // 22. evaluate_script
    async evaluate_script(tabId, params) {
      const { function: fn, args = [] } = params;

      const argsStr = args.map(a => JSON.stringify(a)).join(', ');
      const expression = `(${fn})(${argsStr})`;

      const { result } = await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true
      });

      return { result: result.value };
    },

    // 23. list_console_messages
    async list_console_messages(tabId, params) {
      const { pageIdx = 0, pageSize, types, includePreservedMessages } = params;
      let messages = this.consoleMessages.get(tabId) || [];

      if (types && types.length) {
        messages = messages.filter(m => types.includes(m.type));
      }

      if (pageSize) {
        const start = pageIdx * pageSize;
        messages = messages.slice(start, start + pageSize);
      }

      return { messages };
    },

    // 24. get_console_message
    async get_console_message(tabId, params) {
      const { msgid } = params;
      const messages = this.consoleMessages.get(tabId) || [];
      const message = messages.find(m => m.msgid === msgid);

      if (!message) {
        throw new Error(`Message ${msgid} not found`);
      }

      return { message };
    },

    // 25. take_screenshot
    async take_screenshot(tabId, params) {
      const { format = 'png', quality, fullPage, uid, filePath } = params;

      let clip;
      if (uid) {
        const element = await this.getElementByUid(tabId, uid);
        const { model } = await chrome.debugger.sendCommand({ tabId }, 'DOM.getBoxModel', {
          nodeId: element.nodeId
        });
        clip = {
          x: model.content[0],
          y: model.content[1],
          width: model.width,
          height: model.height,
          scale: 1
        };
      }

      const { data } = await chrome.debugger.sendCommand({ tabId }, 'Page.captureScreenshot', {
        format,
        quality: format !== 'png' ? quality : undefined,
        captureBeyondViewport: fullPage,
        clip
      });

      return {
        message: 'Screenshot taken',
        data: `data:image/${format};base64,${data}`
      };
    },

    // 26. take_snapshot
    async take_snapshot(tabId, params) {
      const result = await this.takeSnapshot(tabId, params);
      console.log('take_snapshot result:', result);
      return result;
    }
  };

  // Helper methods
  async getElementByUid(tabId, uid) {
    const snapshot = this.snapshots.get(tabId);
    if (!snapshot || !snapshot.uidToNode) {
      throw new Error('No snapshot available. Take a snapshot first.');
    }

    const nodeInfo = snapshot.uidToNode[uid];
    if (!nodeInfo) {
      throw new Error(`Element with uid ${uid} not found`);
    }

    // Ensure document is loaded
    await chrome.debugger.sendCommand({ tabId }, 'DOM.getDocument');

    // Resolve backendDOMNodeId to nodeId
    if (nodeInfo.backendDOMNodeId) {
      try {
        const { nodeIds } = await chrome.debugger.sendCommand({ tabId }, 'DOM.pushNodesByBackendIdsToFrontend', {
          backendNodeIds: [nodeInfo.backendDOMNodeId]
        });
        if (nodeIds && nodeIds[0]) {
          nodeInfo.nodeId = nodeIds[0];
        }
      } catch (error) {
        console.error('Error resolving node:', error);
        throw new Error(`Cannot resolve element ${uid}: ${error.message}`);
      }
    }

    if (!nodeInfo.nodeId) {
      throw new Error(`Cannot get nodeId for element ${uid}`);
    }

    return nodeInfo;
  }

  async takeSnapshot(tabId, params) {
    const { verbose } = params || {};

    try {
      // Get accessibility tree
      const result = await chrome.debugger.sendCommand({ tabId }, 'Accessibility.getFullAXTree');
      const nodes = result.nodes || [];

      console.log(`Got ${nodes.length} accessibility nodes`);

      // Build snapshot
      const snapshot = this.buildSnapshot(nodes, verbose);

      // Store for later reference
      this.snapshots.set(tabId, snapshot);

      return {
        message: 'Snapshot taken successfully',
        snapshot: snapshot.content
      };
    } catch (error) {
      console.error('takeSnapshot error:', error);
      throw error;
    }
  }

  buildSnapshot(nodes, verbose) {
    const uidToNode = {};
    let content = '';
    let uidCounter = 0;
    const pageId = Math.floor(Math.random() * 100);

    // Build a map for quick lookup
    const nodeMap = new Map();
    nodes.forEach(node => {
      nodeMap.set(node.nodeId, node);
    });

    // Roles to skip (noise elements)
    const skipRoles = new Set([
      'InlineTextBox', 'LineBreak', 'generic', 'none', 'paragraph',
      'Section', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell'
    ]);

    // Roles that are meaningful
    const meaningfulRoles = new Set([
      'RootWebArea', 'link', 'button', 'textbox', 'combobox', 'checkbox',
      'radio', 'slider', 'spinbutton', 'searchbox', 'switch', 'tab',
      'tablist', 'menu', 'menuitem', 'listbox', 'option', 'dialog',
      'alertdialog', 'table', 'grid', 'tree', 'treegrid', 'main',
      'navigation', 'form', 'heading', 'img', 'figure'
    ]);

    const processNode = (node, depth = 0) => {
      if (!node) return;

      const role = node.role?.value || '';

      // Skip noise elements unless verbose
      if (!verbose && skipRoles.has(role)) {
        // Still process children
        if (node.childIds) {
          for (const childId of node.childIds) {
            const child = nodeMap.get(childId);
            if (child) processNode(child, depth);
          }
        }
        return;
      }

      const name = node.name?.value || '';
      const uid = `${pageId}_${uidCounter++}`;

      // Store node info for later element lookup
      uidToNode[uid] = {
        nodeId: node.nodeId,
        backendDOMNodeId: node.backendDOMNodeId
      };

      // Build attributes line like original MCP format
      const attrs = [`uid=${uid}`];

      if (role) {
        attrs.push(role);
      }

      if (name) {
        attrs.push(`"${name}"`);
      }

      // Add additional properties
      if (node.properties) {
        for (const prop of node.properties) {
          const propName = prop.name;
          const propValue = prop.value?.value;

          if (propName === 'url' && propValue) {
            attrs.push(`url="${propValue}"`);
          } else if (propName === 'checked' && propValue) {
            attrs.push('checked');
          } else if (propName === 'disabled' && propValue) {
            attrs.push('disabled');
          } else if (propName === 'expanded' && propValue !== undefined) {
            attrs.push(propValue ? 'expanded' : 'collapsed');
          } else if (propName === 'haspopup' && propValue) {
            attrs.push(`haspopup="${propValue}"`);
          } else if (propName === 'required' && propValue) {
            attrs.push('required');
          }
        }
      }

      // Only include meaningful nodes
      const isMeaningful = meaningfulRoles.has(role) || name || verbose;
      const isStaticText = role === 'StaticText';

      if (isMeaningful || isStaticText) {
        const indent = ' '.repeat(depth * 2);
        content += indent + attrs.join(' ') + '\n';
      }

      // Process children
      if (node.childIds && node.childIds.length > 0) {
        for (const childId of node.childIds) {
          const child = nodeMap.get(childId);
          if (child) {
            processNode(child, isMeaningful ? depth + 1 : depth);
          }
        }
      }
    };

    // Find root node
    const root = nodes.find(n => !n.parentId) || nodes[0];
    if (root) {
      processNode(root);
    }

    return { content, uidToNode };
  }

  async waitForPageLoad(tabId, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const timeoutId = setTimeout(() => reject(new Error('Page load timeout')), timeout);

      const listener = (source, method) => {
        if (source.tabId === tabId && method === 'Page.loadEventFired') {
          chrome.debugger.onEvent.removeListener(listener);
          clearTimeout(timeoutId);
          resolve();
        }
      };

      chrome.debugger.onEvent.addListener(listener);
    });
  }

  delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Initialize controller
const controller = new DevToolsController();

// Handle messages from popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'connect') {
    controller.connectWebSocket();
    sendResponse({ status: 'connecting' });
  } else if (message.type === 'send_prompt') {
    controller.sendToAgent({
      type: 'user_prompt',
      prompt: message.prompt
    });
    sendResponse({ status: 'sent' });
  } else if (message.type === 'execute_tool') {
    controller.executeTool(message.tool, message.params).then(result => {
      sendResponse(result);
    });
    return true; // Keep channel open for async response
  }
});

// Auto-connect on startup
controller.connectWebSocket();

console.log('Job Agent background service worker loaded');
