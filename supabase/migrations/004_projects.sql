-- 004 — Projects
--
-- Um projeto pertence a exatamente uma organização (§9) e é o tenant efetivo das
-- tabelas operacionais: telemetria, avaliações, self-healing e workspaces
-- penduram nele, não na organização.

create table if not exists public.projects (
	id uuid primary key default gen_random_uuid(),
	organization_id uuid not null references public.organizations (id) on delete cascade,
	name text not null,
	slug text not null,
	-- A URL do repositório é o vínculo com a fonte de verdade do conteúdo. O
	-- banco guarda o ponteiro; o conteúdo continua no Git (ADR-0002).
	repository_url text,
	default_branch text not null default 'main',
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),

	constraint projects_name_length check (char_length(name) between 1 and 160),
	constraint projects_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
	constraint projects_slug_length check (char_length(slug) between 2 and 64),
	-- Slug único **dentro** da organização, não globalmente: dois clientes
	-- distintos podem chamar o projeto de `portal` sem colidir.
	unique (organization_id, slug)
);

drop trigger if exists projects_set_updated_at on public.projects;
create trigger projects_set_updated_at
	before update on public.projects
	for each row execute function public.set_updated_at();

-- §28: listar os projetos de uma organização é o caminho de leitura mais quente
-- da aplicação, e a RLS de cada tabela filha passa por aqui.
create index if not exists projects_organization_id_idx
	on public.projects (organization_id);

/**
 * A organização dona de um projeto.
 *
 * Existe para que as tabelas filhas não precisem duplicar `organization_id` só
 * para satisfazer a RLS. `security definer` é necessário: sem ele, a consulta
 * a `projects` dispararia a RLS de `projects`, que por sua vez chamaria esta
 * função.
 */
create or replace function public.project_organization(project uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
	select p.organization_id from public.projects p where p.id = project;
$$;

/** "Este projeto pertence a alguma organização da qual sou membro?" */
create or replace function public.can_access_project(project uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select public.is_organization_member(public.project_organization(project));
$$;

/**
 * Escrita em recursos do projeto: `owner`, `admin` e `editor` (§17).
 *
 * `reviewer` e `viewer` ficam de fora — reviewer comenta sobre o que existe, não
 * cria recurso.
 */
create or replace function public.can_write_project(project uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select public.has_organization_role(
		public.project_organization(project),
		array['owner', 'admin', 'editor']::public.organization_role[]
	);
$$;
