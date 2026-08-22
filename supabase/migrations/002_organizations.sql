-- 002 — Organizations
--
-- Multi-tenancy desde o início (§7). Introduzir organização depois obrigaria a
-- reescrever cada policy de RLS e a migrar dados sem tenant — é barato agora e
-- caro depois.

create table if not exists public.organizations (
	id uuid primary key default gen_random_uuid(),
	name text not null,
	-- `slug` é o identificador que aparece em URL. Único e imutável na prática:
	-- trocá-lo quebra links já compartilhados.
	slug text not null unique,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),

	constraint organizations_name_length check (char_length(name) between 1 and 160),
	-- Restringido a minúsculas, dígitos e hífen: um slug com maiúscula ou espaço
	-- vira duas URLs para o mesmo recurso, e a unicidade acima não pegaria isso.
	constraint organizations_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	constraint organizations_slug_length check (char_length(slug) between 2 and 64)
);

drop trigger if exists organizations_set_updated_at on public.organizations;
create trigger organizations_set_updated_at
	before update on public.organizations
	for each row execute function public.set_updated_at();
