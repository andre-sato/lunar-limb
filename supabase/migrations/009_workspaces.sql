-- 009 — Agent workspaces
--
-- O **estado** do workspace de um agente (§15), não o seu conteúdo. Os rascunhos
-- continuam em disco e chegam ao repositório por pull request (ADR-0010); o
-- banco responde "este workspace ainda está ativo, e de quem é?".

do $$
begin
	if not exists (select 1 from pg_type where typname = 'workspace_status') then
		create type public.workspace_status as enum ('active', 'archived', 'completed', 'failed');
	end if;
end
$$;

create table if not exists public.workspaces (
	id uuid primary key default gen_random_uuid(),
	project_id uuid not null references public.projects (id) on delete cascade,
	-- `on delete set null`: o workspace sobrevive à saída do dono. Apagá-lo junto
	-- descartaria o estado de trabalho que alguém ainda pode precisar arquivar.
	owner_user_id uuid references public.profiles (id) on delete set null,
	name text not null,
	status public.workspace_status not null default 'active',
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),

	constraint workspaces_name_length check (char_length(name) between 1 and 160)
);

drop trigger if exists workspaces_set_updated_at on public.workspaces;
create trigger workspaces_set_updated_at
	before update on public.workspaces
	for each row execute function public.set_updated_at();

-- §28. A listagem é por projeto; o filtro por status acompanha e é seletivo o
-- bastante para não pedir índice próprio.
create index if not exists workspaces_project_idx
	on public.workspaces (project_id);
