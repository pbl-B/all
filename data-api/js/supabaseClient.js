import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Supabaseの接続情報
export const SUPABASE_URL = "https://ycpnqmncdkhrrpremwap.supabase.co";
export const SUPABASE_KEY = "sb_publishable_zp0xAlZ1gLsjxJMCMoZiyA_XUppcDRS";

// Supabaseとの接続
export const supabaseClient = createClient(
    SUPABASE_URL,
    SUPABASE_KEY
);