(function () {
  const { SUPABASE_URL } = window.APP_CONFIG;
  const SESSION_STORAGE_KEY = "yz_anon_session_token";

  const entrySection = document.getElementById("entry-section");
  const chatSection = document.getElementById("chat-section");
  const codeForm = document.getElementById("code-form");
  const codeInput = document.getElementById("ticket-code-input");
  const entryError = document.getElementById("entry-error");

  const chatTicketTitle = document.getElementById("chat-ticket-title");
  const chatExpiryInfo = document.getElementById("chat-expiry-info");
  const chatMessages = document.getElementById("chat-messages");
  const chatError = document.getElementById("chat-error");
  const sendMsgForm = document.getElementById("send-msg-form");
  const chatMsgInput = document.getElementById("chat-message-input");
  const leaveChatBtn = document.getElementById("leave-chat-btn");

  let pollTimer = null;

  async function callValidateEdge(payload) {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/validate-ticket`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || "Permintaan gagal diproses.");
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function renderMessages(messages) {
    chatMessages.innerHTML = "";
    for (const m of messages) {
      const div = document.createElement("div");
      div.className = `msg ${m.sender_type}`;
      const label =
        m.sender_type === "visitor"
          ? "Anda (Anonim)"
          : m.sender_type === "system"
          ? "Sistem"
          : m.sender_type.toUpperCase();
      const timeStr = new Date(m.created_at).toLocaleTimeString("id-ID", {
        hour: "2-digit",
        minute: "2-digit",
      });
      div.innerHTML = `<div class="meta">${label} • ${timeStr}</div><div>${escapeHtml(m.message)}</div>`;
      chatMessages.appendChild(div);
    }
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function resetToAnonymousEntry(messageText = "") {
    stopPolling();
    sessionStorage.removeItem(SESSION_STORAGE_KEY);
    chatSection.classList.add("hidden");
    entrySection.classList.remove("hidden");
    codeInput.value = "";
    entryError.textContent = messageText;
  }

  async function syncMessages() {
    const token = sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!token) return;
    try {
      const data = await callValidateEdge({
        action: "get_messages",
        session_token: token,
      });
      chatTicketTitle.textContent = `Tiket ${data.ticket.code}`;
      chatExpiryInfo.textContent = `Berlaku sampai: ${new Date(data.ticket.expires_at).toLocaleString("id-ID")}`;
      chatError.textContent = "";
      renderMessages(data.messages || []);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        resetToAnonymousEntry(err.message);
      } else {
        chatError.textContent = err.message;
      }
    }
  }

  function startChatRoom(ticketInfo) {
    entrySection.classList.add("hidden");
    chatSection.classList.remove("hidden");
    chatTicketTitle.textContent = `Tiket ${ticketInfo.code}`;
    chatExpiryInfo.textContent = `Berlaku sampai: ${new Date(ticketInfo.expires_at).toLocaleString("id-ID")}`;
    syncMessages();
    stopPolling();
    pollTimer = setInterval(syncMessages, 3000);
  }

  codeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    entryError.textContent = "";
    const code = codeInput.value.trim().toUpperCase();
    try {
      const data = await callValidateEdge({ action: "validate_code", code });
      sessionStorage.setItem(SESSION_STORAGE_KEY, data.session_token);
      startChatRoom(data.ticket);
    } catch (err) {
      entryError.textContent = err.message;
    }
  });

  sendMsgForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    chatError.textContent = "";
    const token = sessionStorage.getItem(SESSION_STORAGE_KEY);
    const message = chatMsgInput.value.trim();
    if (!token || !message) return;

    try {
      await callValidateEdge({
        action: "send_message",
        session_token: token,
        message,
      });
      chatMsgInput.value = "";
      await syncMessages();
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        resetToAnonymousEntry(err.message);
      } else {
        chatError.textContent = err.message;
      }
    }
  });

  leaveChatBtn.addEventListener("click", () => resetToAnonymousEntry(""));

  if (sessionStorage.getItem(SESSION_STORAGE_KEY)) {
    syncMessages().then(() => {
      if (sessionStorage.getItem(SESSION_STORAGE_KEY)) {
        chatSection.classList.remove("hidden");
        entrySection.classList.add("hidden");
        stopPolling();
        pollTimer = setInterval(syncMessages, 3000);
      }
    });
  }
})();
