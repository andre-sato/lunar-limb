-- 003 — Organization members
--
-- A tabela que liga usuário a organização, e o ponto de apoio de toda a RLS
-- (§17): "sou membro desta organização?" é a pergunta que todas as policies
-- fazem, direta ou indiretamente.

-- Papel como enum, não como texto livre: um `role` digitado errado numa policy
-- de texto livre não falha — apenas nega acesso silenciosamente, ou o concede.
do $$
begin
	if not exists (select 1 from pg_type where typname = 'organization_role') then
		create type public.organization_role as enum ('owner', 'admin', 'editor', 'reviewer', 'viewer');
	end if;
end
$$;

create table if not exists public.organization_members (
	organization_id uuid not null references public.organizations (id) on delete cascade,
	user_id uuid not null references public.profiles (id) on delete cascade,
	role public.organization_role not null default 'viewer',
	created_at timestamptz not null default now(),

	-- A chave primária composta é a regra de unicidade da spec (§8): um usuário
	-- tem exatamente um papel por organização.
	primary key (organization_id, user_id)
);

-- §28. A PK já cobre `(organization_id, ...)`; o índice por usuário cobre o
-- caminho inverso — "quais organizações este usuário vê?" —, que é executado em
-- toda checagem de RLS e não teria índice de outra forma.
create index if not exists organization_members_user_id_idx
	on public.organization_members (user_id);

create index if not exists organization_members_organization_id_idx
	on public.organization_members (organization_id);

-- Funções de apoio da RLS.
--
-- Elas existem por três motivos, e nenhum é conveniência:
--
-- 1. **Recursão.** Uma policy sobre `organization_members` que consultasse
--    `organization_members` recursaria infinitamente. `security definer` roda com
--    os privilégios do dono, ignora RLS, e corta o ciclo.
-- 2. **Repetição.** A regra de pertencimento aparece em toda tabela multi-tenant.
--    Duplicada, ela diverge; centralizada, corrigir um caso corrige todos.
-- 3. **Plano de consulta.** `stable` permite ao Postgres avaliar a função uma vez
--    por consulta em vez de uma vez por linha.
create or replace function public.is_organization_member(org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select exists (
		select 1
		from public.organization_members m
		where m.organization_id = org_id
		  and m.user_id = auth.uid()
	);
$$;

/**
 * Verdadeiro quando o papel do usuário na organização está entre os informados.
 *
 * Recebe uma lista em vez de um nível mínimo: os papéis não formam uma linha
 * reta. `reviewer` não é "menos que editor" — é outra coisa, e uma comparação
 * ordinal obrigaria a inventar uma ordem que o domínio não tem.
 */
create or replace function public.has_organization_role(
	org_id uuid,
	roles public.organization_role[]
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select exists (
		select 1
		from public.organization_members m
		where m.organization_id = org_id
		  and m.user_id = auth.uid()
		  and m.role = any (roles)
	);
$$;

/** Atalho para as operações administrativas (§17): gerir membros e projetos. */
create or replace function public.is_organization_admin(org_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select public.has_organization_role(org_id, array['owner', 'admin']::public.organization_role[]);
$$;

/**
 * Papel do usuário atual, ou `null` se não for membro.
 *
 * Devolver `null` em vez de um papel-padrão é deliberado: um padrão como
 * `viewer` faria não-membro parecer membro de leitura para qualquer código que
 * não checasse o caso nulo.
 */
create or replace function public.current_organization_role(org_id uuid)
returns public.organization_role
language sql
stable
security definer
set search_path = public
as $$
	select m.role
	from public.organization_members m
	where m.organization_id = org_id
	  and m.user_id = auth.uid();
$$;

/**
 * Quem cria a organização vira `owner`.
 *
 * Sem isto há um impasse: a RLS de `organizations` só deixa ver as organizações
 * das quais se é membro, e só é possível virar membro através de uma
 * organização visível. O criador ficaria trancado do lado de fora do que acabou
 * de criar.
 *
 * Resolver na aplicação exigiria duas escritas sem transação entre elas — e uma
 * falha no meio deixaria uma organização órfã, sem dono e invisível para todos.
 */
create or replace function public.handle_new_organization()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
	-- `auth.uid()` é nulo quando a organização nasce de um seed ou da chave de
	-- serviço. Aí não há a quem dar posse, e a inserção segue sem membro.
	if auth.uid() is not null then
		insert into public.organization_members (organization_id, user_id, role)
		values (new.id, auth.uid(), 'owner')
		on conflict (organization_id, user_id) do nothing;
	end if;

	return new;
end;
$$;

drop trigger if exists on_organization_created on public.organizations;
create trigger on_organization_created
	after insert on public.organizations
	for each row execute function public.handle_new_organization();

/**
 * Uma organização não pode ficar sem `owner`.
 *
 * O caso não é hipotético: um `owner` que se rebaixa a `viewer` para "testar a
 * visão do usuário" deixaria a organização sem ninguém capaz de gerir membros —
 * e sem ninguém capaz de promover alguém de volta. Não há como sair desse
 * estado pela aplicação.
 */
create or replace function public.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
	target_org uuid := coalesce(old.organization_id, new.organization_id);
	remaining integer;
begin
	-- Só interessa quando o registro afetado era de um owner e deixa de ser.
	if old.role is distinct from 'owner' then
		return coalesce(new, old);
	end if;
	if tg_op = 'UPDATE' and new.role = 'owner' then
		return new;
	end if;

	select count(*) into remaining
	from public.organization_members m
	where m.organization_id = target_org
	  and m.role = 'owner'
	  and m.user_id <> old.user_id;

	if remaining = 0 then
		raise exception 'a organização precisa de ao menos um owner'
			using errcode = 'integrity_constraint_violation';
	end if;

	return coalesce(new, old);
end;
$$;

drop trigger if exists organization_members_protect_last_owner on public.organization_members;
create trigger organization_members_protect_last_owner
	before update or delete on public.organization_members
	for each row execute function public.protect_last_owner();
