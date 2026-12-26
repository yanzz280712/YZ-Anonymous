import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  createAdminClient,
  getAuthenticatedStaff,
  jsonResponse,
} from "../_shared/ticket-utils.ts";

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Metode tidak diizinkan. Gunakan POST." }, 405);
  }

  try {
    const supabase = createAdminClient();
    const staff = await getAuthenticatedStaff(req, supabase);
    if (!staff) {
      return jsonResponse({ error: "Akses ditolak. Hanya Admin atau Operator yang login." }, 401);
    }

    const body = await req.json().catch(() => ({}));
    const ticketId = String(body?.ticket_id ?? "").trim();
    const nextStatus = String(body?.status ?? "").trim();
    const extraMinutes = Number(body?.extend_minutes ?? 0);

    if (!ticketId) {
      return jsonResponse({ error: "ticket_id wajib diisi." }, 400);
    }

    const { data: ticket, error: fetchErr } = await supabase
      .from("tickets")
      .select("id, code, created_by, status, expires_at")
      .eq("id", ticketId)
      .single();

    if (fetchErr || !ticket) {
      return jsonResponse({ error: "Tiket tidak ditemukan." }, 404);
    }

    if (staff.role === "operator" && ticket.created_by !== staff.userId) {
      return jsonResponse(
        { error: "Operator hanya dapat mengelola tiket yang dibuat oleh dirinya sendiri." },
        403
      );
    }

    const updates: Record<string, unknown> = {};

    if (Number.isFinite(extraMinutes) && extraMinutes > 0) {
      const baseTime = Math.max(Date.now(), new Date(ticket.expires_at).getTime());
      updates.expires_at = new Date(baseTime + Math.floor(extraMinutes) * 60 * 1000).toISOString();
      if (ticket.status === "expired") {
        updates.status = "active";
        updates.closed_at = null;
      }
    }

    if (nextStatus) {
      if (!["active", "completed", "expired"].includes(nextStatus)) {
        return jsonResponse({ error: "Status tiket tidak valid." }, 400);
      }
      updates.status = nextStatus;
      updates.closed_at = nextStatus === "completed" ? new Date().toISOString() : null;
    }

    if (Object.keys(updates).length === 0) {
      return jsonResponse({ error: "Tidak ada perubahan status atau durasi yang dikirim." }, 400);
    }

    const { data: updated, error: updateErr } = await supabase
      .from("tickets")
      .update(updates)
      .eq("id", ticket.id)
      .select("id, code, created_by, status, duration_minutes, expires_at, closed_at, updated_at")
      .single();

    if (updateErr || !updated) {
      return jsonResponse({ error: "Gagal memperbarui tiket." }, 500);
    }

    if (updated.status === "completed" || updated.status === "expired") {
      await supabase
        .from("visitor_sessions")
        .update({ revoked_at: new Date().toISOString() })
        .eq("ticket_id", ticket.id)
        .is("revoked_at", null);
    }

    await supabase.from("chat_messages").insert({
      ticket_id: ticket.id,
      sender_type: "system",
      message: `Status tiket ${ticket.code} diperbarui menjadi '${updated.status}' oleh ${staff.fullName}.`,
    });

    return jsonResponse({ ticket: updated });
  } catch (err) {
    return jsonResponse({ error: (err as Error).message || "Terjadi kesalahan server." }, 500);
  }
});
