import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import {
  corsHeaders,
  createAdminClient,
  generateTicketCode,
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
    const rawDuration = Number(body?.duration_minutes ?? 60);
    const durationMinutes = Number.isFinite(rawDuration) ? Math.floor(rawDuration) : 60;

    if (durationMinutes < 1 || durationMinutes > 10080) {
      return jsonResponse(
        { error: "Masa berlaku harus antara 1 sampai 10080 menit (maksimal 7 hari)." },
        400
      );
    }

    let createdTicket = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const code = generateTicketCode();
      const expiresAt = new Date(Date.now() + durationMinutes * 60 * 1000).toISOString();

      const { data, error } = await supabase
        .from("tickets")
        .insert({
          code,
          created_by: staff.userId,
          status: "active",
          duration_minutes: durationMinutes,
          expires_at: expiresAt,
        })
        .select("id, code, created_by, status, duration_minutes, expires_at, created_at")
        .single();

      if (!error && data) {
        createdTicket = data;
        break;
      }

      if (error?.code !== "23505") {
        return jsonResponse({ error: error?.message ?? "Gagal membuat tiket." }, 500);
      }
    }

    if (!createdTicket) {
      return jsonResponse({ error: "Gagal menghasilkan kode tiket unik setelah beberapa percobaan." }, 500);
    }

    await supabase.from("chat_messages").insert({
      ticket_id: createdTicket.id,
      sender_type: "system",
      message: `Tiket ${createdTicket.code} dibuat oleh ${staff.fullName} (${staff.role}) dengan masa berlaku ${durationMinutes} menit.`,
    });

    return jsonResponse({
      ticket: createdTicket,
      created_by_role: staff.role,
    }, 201);
  } catch (err) {
    return jsonResponse({ error: (err as Error).message || "Terjadi kesalahan server." }, 500);
  }
});
