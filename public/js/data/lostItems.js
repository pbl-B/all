import { supabaseClient } from "./supabaseClient.js";
import { logDataAccessError } from "./dataAccessLogger.js";

// ========================================
// ① 保管中の落とし物一覧を取得
// ========================================
export async function getLostItems() {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .select("*")
        .eq("status", "stored")
        .order("created_at", { ascending: false });

    if (error) {
        logDataAccessError("保管物一覧取得エラー", error);
        throw error;
    }

    return data;
}


// ========================================
// ② 指定した落とし物の詳細を取得
// ========================================
export async function getLostItemById(itemId) {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .select("*")
        .eq("item_id", itemId)
        .single();

    if (error) {
        logDataAccessError("保管物詳細取得エラー", error);
        throw error;
    }

    return data;
}


// ========================================
// ③ 新しい落とし物を登録
// ========================================
export async function addLostItem(item) {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .insert(item)
        .select()
        .single();

    if (error) {
        logDataAccessError("保管物登録エラー", error);
        throw error;
    }

    return data;
}


// ========================================
// ④ 落とし物の情報を編集
// ========================================
export async function updateLostItem(itemId, updates) {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .update(updates)
        .eq("item_id", itemId)
        .select()
        .single();

    if (error) {
        logDataAccessError("保管物編集エラー", error);
        throw error;
    }

    return data;
}


// ========================================
// ⑤ 落とし物を削除
// ========================================
export async function deleteLostItem(itemId) {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .delete()
        .eq("item_id", itemId)
        .select()
        .single();

    if (error) {
        logDataAccessError("保管物削除エラー", error);
        throw error;
    }

    return data;
}


// ========================================
// ⑥ 返却済みの落とし物一覧を取得
// ========================================
export async function getReturnedItems() {

    const { data, error } = await supabaseClient
        .from("lost_items")
        .select("*")
        .eq("status", "returned")
        .order("returned_at", { ascending: false });

    if (error) {
        logDataAccessError("返却済み一覧取得エラー", error);
        throw error;
    }

    return data;
}