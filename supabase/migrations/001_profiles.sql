-- 001 — Profiles
--
-- `profiles` é o complemento aplicacional de `auth.users`. A separação não é
-- estética: `auth.users` pertence ao Supabase Auth e não deve ser estendida com
-- colunas de domínio — uma migration do Auth pode reescrever aquele schema.
--
-- Nenhuma credencial mora aqui. Senha, recuperação e sessão continuam sob
-- responsabilidade do Auth (§6, §32).

create extension if not exists "pgcrypto";

-- `updated_at` mantido pelo banco, não pela aplicação: um cliente que esquece de
-- setar o campo produziria histórico silenciosamente errado, e a aplicação não é
-- o único caminho de escrita (há SQL manual, seeds e o painel do Supabase).
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
	new.updated_at = now();
	return new;
end;
$$;

create table if not exists public.profiles (
	-- Mesmo id de `auth.users`: o profile é o mesmo sujeito, não uma entidade
	-- paralela com a sua própria chave. `on delete cascade` faz o apagamento do
	-- usuário no Auth levar o profile junto.
	id uuid primary key references auth.users (id) on delete cascade,
	display_name text,
	avatar_url text,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),

	constraint profiles_display_name_length check (
		display_name is null or char_length(display_name) between 1 and 120
	)
);

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
	before update on public.profiles
	for each row execute function public.set_updated_at();

-- Criação do profile no cadastro (§25).
--
-- Fica num trigger, e não na aplicação, porque o cadastro pode acontecer por
-- caminhos que a aplicação não controla: link mágico, convite pelo painel,
-- recuperação. Um profile ausente quebraria toda consulta que faz join nele.
--
-- `on conflict do nothing` torna a criação idempotente, como a spec exige: o
-- trigger pode ser reexecutado numa reidratação sem falhar.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
	insert into public.profiles (id, display_name)
	values (
		new.id,
		-- O nome vem dos metadados quando o cadastro os enviou; senão, a parte
		-- local do e-mail. Guardar o e-mail inteiro aqui duplicaria PII que já
		-- vive em `auth.users`.
		coalesce(
			nullif(new.raw_user_meta_data ->> 'display_name', ''),
			split_part(new.email, '@', 1)
		)
	)
	on conflict (id) do nothing;

	return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
	after insert on auth.users
	for each row execute function public.handle_new_user();
