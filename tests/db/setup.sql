-- The parts of Supabase the migrations rely on.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create table auth.users (id uuid primary key, email text, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
create table public.knowledge_items (id int, technique text, issue_category text, is_deprecated boolean, deleted_at timestamptz);
create table public.sources (id int);
create table public.source_refresh_runs (id int);
create table public.agent_runs (id int);
