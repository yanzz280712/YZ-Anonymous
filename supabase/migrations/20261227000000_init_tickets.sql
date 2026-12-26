-- Skema Database Sistem Tiket Chat (YZ-XXXX) dengan Supabase
-- Jalankan melalui Supabase CLI (`supabase db push`) atau SQL Editor.

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Tabel profil pengguna (Admin dan Operator)
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Tabel tiket chat
CREATE TABLE IF NOT EXISTS public.tickets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE CHECK (code ~ '^YZ-[A-Z0-9]{4}$'),
    created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'expired')),
    duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 10080),
    expires_at TIMESTAMPTZ NOT NULL,
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tickets_code ON public.tickets(code);
CREATE INDEX IF NOT EXISTS idx_tickets_created_by ON public.tickets(created_by);
CREATE INDEX IF NOT EXISTS idx_tickets_status_expires ON public.tickets(status, expires_at);

-- Tabel sesi anonim pengunjung yang terhubung ke tiket
CREATE TABLE IF NOT EXISTS public.visitor_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
    session_token_hash TEXT NOT NULL UNIQUE,
    visitor_label TEXT NOT NULL DEFAULT 'Pengunjung Anonim',
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_visitor_sessions_ticket ON public.visitor_sessions(ticket_id);
CREATE INDEX IF NOT EXISTS idx_visitor_sessions_token_hash ON public.visitor_sessions(session_token_hash);

-- Tabel pesan chat dalam tiket
CREATE TABLE IF NOT EXISTS public.chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id UUID NOT NULL REFERENCES public.tickets(id) ON DELETE CASCADE,
    sender_type TEXT NOT NULL CHECK (sender_type IN ('visitor', 'operator', 'admin', 'system')),
    sender_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    visitor_session_id UUID REFERENCES public.visitor_sessions(id) ON DELETE SET NULL,
    message TEXT NOT NULL CHECK (char_length(trim(message)) > 0 AND char_length(message) <= 4000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_messages_ticket_created ON public.chat_messages(ticket_id, created_at);

-- Helper fungsi: cek apakah tiket masih valid secara waktu & status
CREATE OR REPLACE FUNCTION public.is_ticket_usable(p_ticket_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_status TEXT;
    v_expires_at TIMESTAMPTZ;
BEGIN
    SELECT status, expires_at
    INTO v_status, v_expires_at
    FROM public.tickets
    WHERE id = p_ticket_id;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    IF v_status <> 'active' THEN
        RETURN FALSE;
    END IF;

    IF v_expires_at <= NOW() THEN
        RETURN FALSE;
    END IF;

    RETURN TRUE;
END;
$$;

-- Fungsi menandai tiket yang sudah melewati expires_at menjadi 'expired'
CREATE OR REPLACE FUNCTION public.expire_overdue_tickets()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    UPDATE public.tickets
    SET status = 'expired',
        updated_at = NOW()
    WHERE status = 'active'
      AND expires_at <= NOW();

    GET DIAGNOSTICS v_count = ROW_COUNT;

    UPDATE public.visitor_sessions vs
    SET revoked_at = NOW()
    FROM public.tickets t
    WHERE vs.ticket_id = t.id
      AND t.status = 'expired'
      AND vs.revoked_at IS NULL;

    RETURN v_count;
END;
$$;

-- Trigger otomatis memperbarui updated_at
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_tickets_updated_at ON public.tickets;
CREATE TRIGGER trg_tickets_updated_at
BEFORE UPDATE ON public.tickets
FOR EACH ROW
EXECUTE FUNCTION public.touch_updated_at();

-- Aktifkan Row Level Security (RLS) pada semua tabel utama
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.visitor_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

-- Kebijakan profiles: user login bisa membaca profilnya sendiri; admin bisa membaca semua profil
CREATE POLICY "profiles_select_own_or_admin"
ON public.profiles
FOR SELECT
TO authenticated
USING (
    auth.uid() = id
    OR EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.role = 'admin'
    )
);

-- Kebijakan tickets:
-- Admin bisa melihat/mengelola semua tiket; Operator hanya tiket miliknya sendiri.
-- Pengunjung anonim TIDAK punya akses langsung ke tabel tickets.
CREATE POLICY "tickets_select_staff"
ON public.tickets
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND (p.role = 'admin' OR (p.role = 'operator' AND tickets.created_by = auth.uid()))
    )
);

CREATE POLICY "tickets_insert_staff"
ON public.tickets
FOR INSERT
TO authenticated
WITH CHECK (
    created_by = auth.uid()
    AND EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.role IN ('admin', 'operator')
    )
);

CREATE POLICY "tickets_update_staff"
ON public.tickets
FOR UPDATE
TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND (p.role = 'admin' OR (p.role = 'operator' AND tickets.created_by = auth.uid()))
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND (p.role = 'admin' OR (p.role = 'operator' AND tickets.created_by = auth.uid()))
    )
);

-- Kebijakan visitor_sessions: hanya diakses lewat service_role (Edge Functions) / admin
CREATE POLICY "visitor_sessions_admin_select"
ON public.visitor_sessions
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid() AND p.role = 'admin'
    )
);

-- Kebijakan chat_messages:
-- Staff (admin semua tiket, operator tiket miliknya) bisa membaca & mengirim pesan
CREATE POLICY "chat_messages_select_staff"
ON public.chat_messages
FOR SELECT
TO authenticated
USING (
    EXISTS (
        SELECT 1
        FROM public.tickets t
        JOIN public.profiles p ON p.id = auth.uid()
        WHERE t.id = chat_messages.ticket_id
          AND (p.role = 'admin' OR (p.role = 'operator' AND t.created_by = auth.uid()))
    )
);

CREATE POLICY "chat_messages_insert_staff"
ON public.chat_messages
FOR INSERT
TO authenticated
WITH CHECK (
    sender_id = auth.uid()
    AND public.is_ticket_usable(ticket_id)
    AND EXISTS (
        SELECT 1
        FROM public.tickets t
        JOIN public.profiles p ON p.id = auth.uid()
        WHERE t.id = chat_messages.ticket_id
          AND (
              (p.role = 'admin' AND sender_type = 'admin')
              OR (p.role = 'operator' AND t.created_by = auth.uid() AND sender_type = 'operator')
          )
    )
);
