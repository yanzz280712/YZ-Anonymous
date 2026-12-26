(function () {
  const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.APP_CONFIG;
  const supabase = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const loginCard = document.getElementById("login-card");
  const dashboardCard = document.getElementById("dashboard-card");
  const loginForm = document.getElementById("staff-login-form");
  const loginError = document.getElementById("login-error");
  const logoutBtn = document.getElementById("logout-btn");

  const staffNameEl = document.getElementById("staff-name");
  const staffRoleBadge = document.getElementById("staff-role-badge");
  const ticketsHeading = document.getElementById("tickets-heading");

  const createTicketForm = document.getElementById("create-ticket-form");
  const durationInput = document.getElementById("duration-minutes");
  const createFeedback = document.getElementById("create-feedback");
  const createError = document.getElementById("create-error");

  const refreshBtn = document.getElementById("refresh-tickets-btn");
  const ticketsTbody = document.getElementById("tickets-tbody");
  const manageError = document.getElementById("manage-error");

  let currentProfile = null;

  async function getAccessToken() {
    const { data } = await supabase.auth.getSession();
    return data?.session?.access_token ?? null;
  }

  async function callEdgeFunction(fnName, payload) {
    const token = await getAccessToken();
    if (!token) throw new Error("Sesi login tidak ditemukan.");

    const res = await fetch(`${SUPABASE_URL}/functions/v1/${fnName}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Gagal memanggil ${fnName}`);
    }
    return data;
  }

  async function loadTickets() {
    manageError.textContent = "";
    await supabase.rpc("expire_overdue_tickets");

    let query = supabase
      .from("tickets")
      .select("id, code, created_by, status, duration_minutes, expires_at, created_at")
      .order("created_at", { ascending: false });

    if (currentProfile?.role === "operator") {
      query = query.eq("created_by", currentProfile.id);
    }

    const { data, error } = await query;
    if (error) {
      manageError.textContent = error.message;
      return;
    }

    ticketsTbody.innerHTML = "";
    for (const t of data || []) {
      const tr = document.createElement("tr");
      const statusLabel =
        t.status === "active" ? "Aktif" : t.status === "completed" ? "Selesai" : "Kedaluwarsa";
      tr.innerHTML = `
        <td><strong>${t.code}</strong></td>
        <td class="status-${t.status}">${statusLabel}</td>
        <td>${t.duration_minutes} mnt</td>
        <td>${new Date(t.expires_at).toLocaleString("id-ID")}</td>
        <td>
          ${t.status === "active" ? `<button class="sm warn" data-close="${t.id}">Tutup (Selesai)</button>` : ""}
          <button class="sm ghost" data-extend="${t.id}">+30 mnt</button>
        </td>
      `;
      ticketsTbody.appendChild(tr);
    }
  }

  async function initSession() {
    const { data } = await supabase.auth.getSession();
    const user = data?.session?.user;
    if (!user) {
      loginCard.classList.remove("hidden");
      dashboardCard.classList.add("hidden");
      return;
    }

    const { data: profile, error } = await supabase
      .from("profiles")
      .select("id, full_name, role")
      .eq("id", user.id)
      .single();

    if (error || !profile || !["admin", "operator"].includes(profile.role)) {
      loginError.textContent = "Akun ini tidak memiliki hak akses Admin atau Operator.";
      await supabase.auth.signOut();
      return;
    }

    currentProfile = profile;
    staffNameEl.textContent = profile.full_name;
    staffRoleBadge.textContent = profile.role.toUpperCase();
    ticketsHeading.textContent =
      profile.role === "admin" ? "Daftar Seluruh Tiket (Admin)" : "Daftar Tiket Saya (Operator)";

    loginCard.classList.add("hidden");
    dashboardCard.classList.remove("hidden");
    await loadTickets();
  }

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    loginError.textContent = "";
    const email = document.getElementById("login-email").value.trim();
    const password = document.getElementById("login-password").value;

    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      loginError.textContent = error.message;
      return;
    }
    await initSession();
  });

  logoutBtn.addEventListener("click", async () => {
    await supabase.auth.signOut();
    currentProfile = null;
    loginCard.classList.remove("hidden");
    dashboardCard.classList.add("hidden");
  });

  createTicketForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    createFeedback.textContent = "";
    createError.textContent = "";
    const durationMinutes = Number(durationInput.value);

    try {
      const res = await callEdgeFunction("create-ticket", { duration_minutes: durationMinutes });
      createFeedback.textContent = `Tiket baru berhasil dibuat: ${res.ticket.code} (berlaku ${res.ticket.duration_minutes} menit)`;
      await loadTickets();
    } catch (err) {
      createError.textContent = err.message;
    }
  });

  ticketsTbody.addEventListener("click", async (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    manageError.textContent = "";

    try {
      if (target.dataset.close) {
        await callEdgeFunction("manage-ticket", {
          ticket_id: target.dataset.close,
          status: "completed",
        });
        await loadTickets();
      } else if (target.dataset.extend) {
        await callEdgeFunction("manage-ticket", {
          ticket_id: target.dataset.extend,
          extend_minutes: 30,
        });
        await loadTickets();
      }
    } catch (err) {
      manageError.textContent = err.message;
    }
  });

  refreshBtn.addEventListener("click", loadTickets);

  initSession();
})();
