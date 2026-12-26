import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  createAdminClient,
  generateOpaqueToken,
  jsonResponse,
  sha256Hex,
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
    await supabase.rpc("expire_overdue_tickets");

    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "validate_code");

    if (action === "validate_code") {
      const normalizedCode = String(body?.code ?? "").trim().toUpperCase();
      if (!/^YZ-[A-Z0-9]{4}$/.test(normalizedCode)) {
        return jsonResponse({ error: "Format kode tiket tidak valid. Gunakan format YZ-XXXX." }, 400);
      }

      const { data: ticket, error } = await supabase
        .from("tickets")
        .select("id, code, status, expires_at")
        .eq("code", normalizedCode)
        .single();

      if (error || !ticket) {
        return jsonResponse({ error: "Kode tiket tidak ditemukan." }, 404);
      }

      if (ticket.status === "completed") {
        return jsonResponse({ error: "Tiket sudah selesai/ditutup dan tidak dapat digunakan." }, 403);
      }

      if (ticket.status === "expired" || new Date(ticket.expires_at).getTime() <= Date.now()) {
        await supabase
          .from("tickets")
          .update({ status: "expired" })
          .eq("id", ticket.id);
        return jsonResponse({ error: "Tiket sudah kedaluwarsa." }, 403);
      }

      const rawSessionToken = generateOpaqueToken();
      const tokenHash = await sha256Hex(rawSessionToken);
      const sessionExpiresAt = ticket.expires_at;

      const { data: sessionRow, error: sessionErr } = await supabase
        .from("visitor_sessions")
        .insert({
          ticket_id: ticket.id,
          session_token_hash: tokenHash,
          visitor_label: "Pengunjung Anonim",
          expires_at: sessionExpiresAt,
        })
        .select("id, ticket_id, expires_at")
        .single();

      if (sessionErr || !sessionRow) {
        return jsonResponse({ error: "Gagal membuat sesi anonim." }, 500);
      }

      return jsonResponse({
        valid: true,
        session_token: rawSessionToken,
        session_expires_at: sessionRow.expires_at,
        ticket: {
          id: ticket.id,
          code: ticket.code,
          status: ticket.status,
          expires_at: ticket.expires_at,
        },
      });
    }

    const sessionToken = String(body?.session_token ?? "").trim();
    if (!sessionToken) {
      return jsonResponse({ error: "Token sesi anonim diperlukan." }, 401);
    }

    const tokenHash = await sha256Hex(sessionToken);
    const { data: sessionRow, error: sessError } = await supabase
      .from("visitor_sessions")
      .select("id, ticket_id, expires_at, revoked_at")
      .eq("session_token_hash", tokenHash)
      .single();

    if (sessError || !sessionRow || sessionRow.revoked_at) {
      return jsonResponse({ error: "Sesi anonim tidak valid atau telah dicabut." }, 401);
    }

    if (new Date(sessionRow.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ error: "Sesi anonim sudah berakhir." }, 401);
    }

    const { data: ticket, error: ticketError } = await supabase
      .from("tickets")
      .select("id, code, status, expires_at")
      .eq("id", sessionRow.ticket_id)
      .single();

    if (ticketError || !ticket) {
      return jsonResponse({ error: "Tiket tidak ditemukan." }, 404);
    }

    if (ticket.status !== "active" || new Date(ticket.expires_at).getTime() <= Date.now()) {
      return jsonResponse(
        {
          error:
            ticket.status === "completed"
              ? "Tiket telah ditutup/selesai oleh petugas."
              : "Tiket sudah kedaluwarsa.",
          ticket_status: ticket.status === "active" ? "expired" : ticket.status,
        },
        403
      );
    }

    if (action === "get_messages") {
      const { data: messages, error: msgError } = await supabase
        .from("chat_messages")
        .select("id, sender_type, message, created_at")
        .eq("ticket_id", ticket.id)
        .order("created_at", { ascending: true });

      if (msgError) {
        return jsonResponse({ error: "Gagal memuat pesan chat." }, 500);
      }

      return jsonResponse({
        ticket: {
          code: ticket.code,
          status: ticket.status,
          expires_at: ticket.expires_at,
        },
        messages: messages ?? [],
      });
    }

    if (action === "send_message") {
      const text = String(body?.message ?? "").trim();
      if (!text) {
        return jsonResponse({ error: "Pesan tidak boleh kosong." }, 400);
      }
      if (text.length > 4000) {
        return jsonResponse({ error: "Pesan maksimal 4000 karakter." }, 400);
      }

      const { data: inserted, error: insError } = await supabase
        .from("chat_messages")
        .insert({
          ticket_id: ticket.id,
          sender_type: "visitor",
          visitor_session_id: sessionRow.id,
          message: text,
        })
        .select("id, sender_type, message, created_at")
        .single();

      if (insError || !inserted) {
        return jsonResponse({ error: "Gagal mengirim pesan." }, 500);
      }

      return jsonResponse({ message: inserted }, 201);
    }

    return jsonResponse({ error: "Aksi tidak dikenali." }, 400);
  } catch (err) {
    return jsonResponse({ error: (err as Error).message || "Terjadi kesalahan server." }, 500);
  }
});
