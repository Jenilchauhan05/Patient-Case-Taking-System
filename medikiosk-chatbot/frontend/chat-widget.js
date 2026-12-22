/**
 * ==========================================================================
 * MediKiosk Assistant — Embeddable Chat Widget JavaScript
 * Self-injecting, responsive, conversation-history maintaining widget
 * Connects to MediKiosk backend at http://localhost:8000/api/chat
 * ==========================================================================
 */

(function () {
  'use strict';

  // Configurable API endpoint (can be overridden via window.MEDIKIOSK_API_URL before script tag)
  const API_ENDPOINT = window.MEDIKIOSK_API_URL || 'http://localhost:8000/api/chat';

  // State management
  const state = {
    isOpen: false,
    hasWelcomed: false,
    isWaiting: false,
    history: [] // [{ role: 'user'|'model', content: string }]
  };

  // SVG Icons
  const ICONS = {
    chat: `<svg viewBox="0 0 24 24"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H6l-2 2V4h16v12z"/></svg>`,
    close: `<svg viewBox="0 0 24 24" fill="none" stroke-width="2.5" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
    minimize: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="5" y1="12" x2="19" y2="12"></line></svg>`,
    maximize: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"></polyline><polyline points="9 21 3 21 3 15"></polyline><line x1="21" y1="3" x2="14" y2="10"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>`,
    restore: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"></polyline><polyline points="20 10 14 10 14 4"></polyline><line x1="14" y1="10" x2="21" y2="3"></line><line x1="3" y1="21" x2="10" y2="14"></line></svg>`,
    hospital: `<svg viewBox="0 0 24 24"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-1 11h-4v4h-4v-4H6v-4h4V6h4v4h4v4z"/></svg>`,
    send: `<svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>`
  };

  // Welcome message as per requirement
  const WELCOME_MESSAGE = "Hi! I'm your MediKiosk assistant. I can help with hospital timings, appointments, and general health questions. How can I help you today?";
  const DISCLAIMER_TEXT = "This assistant gives general information only and is not a substitute for professional medical advice.";

  // DOM Elements
  let triggerBtn, chatWindow, messagesContainer, typingIndicator, inputField, sendBtn, closeBtn, minimizeBtn, maximizeBtn;

  /**
   * Initializes and injects the widget DOM elements into the host page
   */
  function injectWidgetDOM() {
    if (document.getElementById('medikiosk-chat-root')) return;

    const root = document.createElement('div');
    root.id = 'medikiosk-chat-root';
    root.innerHTML = `
      <!-- Trigger Floating Bubble Button -->
      <button class="medikiosk-chat-trigger" id="medikiosk-trigger" aria-label="Open MediKiosk Assistant" title="Need help? Ask MediKiosk Assistant">
        <span class="medikiosk-trigger-icon">${ICONS.chat}</span>
        <span class="medikiosk-trigger-badge"></span>
      </button>

      <!-- Chat Window -->
      <div class="medikiosk-chat-window" id="medikiosk-window" role="dialog" aria-labelledby="medikiosk-title" aria-hidden="true">
        <!-- Header -->
        <div class="medikiosk-chat-header" id="medikiosk-header">
          <div class="medikiosk-header-left">
            <div class="medikiosk-avatar-icon">${ICONS.hospital}</div>
            <div class="medikiosk-header-info">
              <span class="medikiosk-header-title" id="medikiosk-title">MediKiosk Assistant</span>
              <span class="medikiosk-header-status">
                <span class="medikiosk-status-dot"></span> Online • Touchscreen Ready
              </span>
            </div>
          </div>
          <div style="display: flex; align-items: center; gap: 4px;">
            <button class="medikiosk-close-btn" id="medikiosk-min-btn" aria-label="Minimize chat" title="Minimize">
              ${ICONS.minimize}
            </button>
            <button class="medikiosk-close-btn" id="medikiosk-max-btn" aria-label="Maximize chat" title="Maximize">
              ${ICONS.maximize}
            </button>
            <button class="medikiosk-close-btn" id="medikiosk-close-btn" aria-label="Close chat" title="Close">
              ${ICONS.close}
            </button>
          </div>
        </div>

        <!-- Messages Area -->
        <div class="medikiosk-chat-messages" id="medikiosk-messages" role="log" aria-live="polite">
          <!-- Bot typing indicator -->
          <div class="medikiosk-typing-indicator" id="medikiosk-typing" aria-hidden="true">
            <span class="medikiosk-typing-dot"></span>
            <span class="medikiosk-typing-dot"></span>
            <span class="medikiosk-typing-dot"></span>
          </div>
        </div>

        <!-- Input Area -->
        <div class="medikiosk-chat-input-area">
          <input 
            type="text" 
            class="medikiosk-chat-input" 
            id="medikiosk-input" 
            placeholder="Type a question or timing..." 
            autocomplete="off"
            aria-label="Ask hospital question"
          />
          <button class="medikiosk-chat-send-btn" id="medikiosk-send-btn" aria-label="Send message">
            ${ICONS.send}
          </button>
        </div>

        <!-- Disclaimer -->
        <div class="medikiosk-disclaimer">
          ${DISCLAIMER_TEXT}
        </div>
      </div>
    `;

    document.body.appendChild(root);

    // Cache elements
    triggerBtn = document.getElementById('medikiosk-trigger');
    chatWindow = document.getElementById('medikiosk-window');
    messagesContainer = document.getElementById('medikiosk-messages');
    typingIndicator = document.getElementById('medikiosk-typing');
    inputField = document.getElementById('medikiosk-input');
    sendBtn = document.getElementById('medikiosk-send-btn');
    closeBtn = document.getElementById('medikiosk-close-btn');
    minimizeBtn = document.getElementById('medikiosk-min-btn');
    maximizeBtn = document.getElementById('medikiosk-max-btn');

    // Attach listeners
    triggerBtn.addEventListener('click', toggleChat);
    closeBtn.addEventListener('click', toggleChat);
    minimizeBtn.addEventListener('click', toggleMinimize);
    maximizeBtn.addEventListener('click', toggleMaximize);
    document.getElementById('medikiosk-header').addEventListener('click', (e) => {
      if (chatWindow.classList.contains('minimized') && !e.target.closest('button')) {
        toggleMinimize();
      }
    });

    sendBtn.addEventListener('click', handleSendMessage);
    inputField.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleSendMessage();
      }
    });
  }

  function toggleMinimize() {
    const isMin = chatWindow.classList.toggle('minimized');
    if (isMin) {
      chatWindow.classList.remove('maximized');
      minimizeBtn.innerHTML = ICONS.restore;
      minimizeBtn.title = "Restore";
    } else {
      minimizeBtn.innerHTML = ICONS.minimize;
      minimizeBtn.title = "Minimize";
    }
  }

  function toggleMaximize() {
    const isMax = chatWindow.classList.toggle('maximized');
    if (isMax) {
      chatWindow.classList.remove('minimized');
      minimizeBtn.innerHTML = ICONS.minimize;
      maximizeBtn.innerHTML = ICONS.restore;
      maximizeBtn.title = "Restore";
    } else {
      maximizeBtn.innerHTML = ICONS.maximize;
      maximizeBtn.title = "Maximize";
    }
  }

  /**
   * Toggles chat window visibility
   */
  function toggleChat() {
    state.isOpen = !state.isOpen;
    if (state.isOpen) {
      chatWindow.classList.add('open');
      chatWindow.setAttribute('aria-hidden', 'false');
      triggerBtn.style.display = 'none';

      // On first open, show welcome message
      if (!state.hasWelcomed) {
        appendMessage('bot', WELCOME_MESSAGE);
        state.hasWelcomed = true;
      }

      setTimeout(() => inputField.focus(), 150);
    } else {
      chatWindow.classList.remove('open');
      chatWindow.setAttribute('aria-hidden', 'true');
      triggerBtn.style.display = 'flex';
    }
  }

  /**
   * Appends a message bubble into the chat view
   */
  function appendMessage(sender, text) {
    const msgEl = document.createElement('div');
    msgEl.className = `medikiosk-message ${sender}`;

    // Format newlines as <br> and sanitize text
    const cleanText = escapeHTML(text).replace(/\n/g, '<br>');
    msgEl.innerHTML = cleanText;

    // Insert before typing indicator
    messagesContainer.insertBefore(msgEl, typingIndicator);
    scrollToBottom();
  }

  /**
   * Simple HTML escaping for security
   */
  function escapeHTML(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  /**
   * Scrolls chat messages container to the bottom
   */
  function scrollToBottom() {
    messagesContainer.scrollTop = messagesContainer.scrollHeight;
  }

  /**
   * Controls typing indicator display
   */
  function setTyping(isTyping) {
    state.isWaiting = isTyping;
    if (isTyping) {
      typingIndicator.classList.add('active');
      typingIndicator.setAttribute('aria-hidden', 'false');
      messagesContainer.appendChild(typingIndicator); // Ensure at bottom
      scrollToBottom();
    } else {
      typingIndicator.classList.remove('active');
      typingIndicator.setAttribute('aria-hidden', 'true');
    }
  }

  /**
   * Handles user sending a message
   */
  async function handleSendMessage() {
    const text = inputField.value.trim();
    if (!text || state.isWaiting) return;

    // Clear input
    inputField.value = '';

    // Render user message in UI
    appendMessage('user', text);

    // Record user turn in local history
    state.history.push({ role: 'user', content: text });

    // Show typing dots
    setTyping(true);

    try {
      const response = await fetch(API_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify({
          message: text,
          history: state.history.slice(0, -1) // send preceding context
        })
      });

      if (!response.ok) {
        if (response.status === 429) {
          throw new Error("You're sending messages too fast. Please wait a minute before trying again.");
        }
        throw new Error(`Server responded with status ${response.status}`);
      }

      const data = await response.json();
      const botReply = data.reply || "Thank you for asking. Please check the kiosk screen for further details.";

      // Record bot turn in history
      state.history.push({ role: 'model', content: botReply });

      // Render bot message in UI
      setTyping(false);
      appendMessage('bot', botReply);

    } catch (err) {
      setTyping(false);
      console.error('[MediKiosk Chatbot Error]', err);

      let errorFallback = "I'm having trouble connecting to the hospital assistant right now. " +
        "Please tap 'Book Appointment' on this kiosk screen or visit Registration Counter 2 for help.";

      if (err.message.includes("too fast")) {
        errorFallback = err.message;
      }

      appendMessage('bot', errorFallback);
    }
  }

  // Auto-initialize when document is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', injectWidgetDOM);
  } else {
    injectWidgetDOM();
  }

  // Expose API for custom integration if needed
  window.MediKioskChat = {
    open: () => { if (!state.isOpen) toggleChat(); },
    close: () => { if (state.isOpen) toggleChat(); },
    toggle: toggleChat,
    clearHistory: () => {
      state.history = [];
      const msgs = messagesContainer.querySelectorAll('.medikiosk-message');
      msgs.forEach(m => m.remove());
      appendMessage('bot', WELCOME_MESSAGE);
    }
  };

})();
