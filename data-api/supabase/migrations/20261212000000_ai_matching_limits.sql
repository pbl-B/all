-- レビュー後にSupabase SQL Editor等でpostgresとして実行する。自動実行はしない。
-- 前提: public.users(user_id uuid, role) が存在し、roleを学生が変更できないこと。
-- ai_matching_privateはData APIのExposed schemasに追加しないこと。
-- 同じSQLの再実行は既存カウンタを保持し、関数定義と既知のロールへの権限を再設定する。
begin;

create schema if not exists ai_matching_private authorization postgres;
alter schema ai_matching_private owner to postgres;
revoke all on schema ai_matching_private from public, anon, authenticated, service_role;

create table if not exists ai_matching_private.daily_app_usage (
  usage_date date primary key,
  attempts integer not null default 0 check (attempts between 0 and 100)
);
create table if not exists ai_matching_private.daily_user_usage (
  usage_date date not null,
  user_id uuid not null,
  attempts integer not null default 0 check (attempts between 0 and 20),
  primary key (usage_date, user_id)
);
alter table ai_matching_private.daily_app_usage owner to postgres;
alter table ai_matching_private.daily_user_usage owner to postgres;
alter table ai_matching_private.daily_app_usage enable row level security;
alter table ai_matching_private.daily_user_usage enable row level security;
-- ポリシーは設けない。一般ユーザーはSELECTも書き込みも不可。
revoke all on all tables in schema ai_matching_private from public, anon, authenticated, service_role;

-- 実処理はData APIの非公開スキーマに置く。
create or replace function ai_matching_private.consume_ai_matching_attempt()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_day date;
  v_user_count integer;
  v_app_count integer;
begin
  if v_user_id is null then
    raise sqlstate 'PT401' using message = 'Authentication required';
  end if;

  -- 全呼び出しを同じトランザクションロックで直列化する。
  -- 上限は1日100回のため単純な全体ロックを採用。例外時も自動解放される。
  perform pg_catalog.pg_advisory_xact_lock(20261212, 10020);

  -- メタデータ・引数を信用しない。DefinerであってもDB上のroleを明示的に検証。
  if not exists (
    select 1 from public.users as u
    where u.user_id = v_user_id and u.role = 'admin'
  ) then
    raise insufficient_privilege using message = 'Admin role required';
  end if;

  -- ロック待ち後のDB実時刻で日付を決める。JST 0時から別の行を使うためリセットジョブ不要。
  v_day := (pg_catalog.clock_timestamp() at time zone 'Asia/Tokyo')::date;
  insert into ai_matching_private.daily_app_usage (usage_date)
    values (v_day) on conflict do nothing;
  insert into ai_matching_private.daily_user_usage (usage_date, user_id)
    values (v_day, v_user_id) on conflict do nothing;

  select attempts into strict v_app_count
    from ai_matching_private.daily_app_usage where usage_date = v_day;
  select attempts into strict v_user_count
    from ai_matching_private.daily_user_usage where usage_date = v_day and user_id = v_user_id;

  if v_user_count >= 20 then
    return pg_catalog.jsonb_build_object('allowed', false, 'code', 'USER_DAILY_LIMIT');
  end if;
  if v_app_count >= 100 then
    return pg_catalog.jsonb_build_object('allowed', false, 'code', 'APP_DAILY_LIMIT');
  end if;

  -- 2テーブルの加算は同じRPCトランザクション内。片方が失敗すれば両方ロールバック。
  update ai_matching_private.daily_app_usage set attempts = attempts + 1 where usage_date = v_day;
  update ai_matching_private.daily_user_usage set attempts = attempts + 1
    where usage_date = v_day and user_id = v_user_id;
  return pg_catalog.jsonb_build_object('allowed', true, 'code', 'ALLOWED');
end;
$$;

alter function ai_matching_private.consume_ai_matching_attempt() owner to postgres;
revoke all on function ai_matching_private.consume_ai_matching_attempt() from public, anon, authenticated, service_role;
-- INVOKERラッパーも呼び出し元の権限で内部関数を解決・実行する。
-- このUSAGE/EXECUTEは必要。テーブル権限・スキーマCREATE権限は与えない。
grant usage on schema ai_matching_private to authenticated;
grant execute on function ai_matching_private.consume_ai_matching_attempt() to authenticated;

-- 旧版の公開SECURITY DEFINER関数も、同じ署名のままINVOKERへ置き換える。
-- 再実行時もテーブルと利用回数を保持する。
create or replace function public.consume_ai_matching_attempt()
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select ai_matching_private.consume_ai_matching_attempt();
$$;

alter function public.consume_ai_matching_attempt() owner to postgres;
revoke all on function public.consume_ai_matching_attempt() from public, anon, authenticated, service_role;
grant execute on function public.consume_ai_matching_attempt() to authenticated;
comment on function public.consume_ai_matching_attempt() is
  'Admin AI attempt reservation: 20/user/day, 100/app/day, Asia/Tokyo. No refund on AI failure.';

notify pgrst, 'reload schema';
commit;
