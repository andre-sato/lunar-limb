-- 010 — Row Level Security
--
-- RLS é obrigatória (§17, §32). A razão é simples de enunciar e cara de
-- aprender: com `SUPABASE_ANON_KEY` no navegador, o cliente fala PostgREST
-- diretamente. Uma checagem que só existe no código da aplicação é uma checagem
-- que o cliente pode contornar não usando a aplicação.
--
-- A cadeia é sempre a mesma:
--
--     auth.uid() -> organization_members -> organizations -> projects -> recursos
--
-- e está implementada nas funções `is_organization_member`,
-- `is_organization_admin`, `can_access_project` e `can_write_project`, criadas
-- nas migrations 003 e 004.
--
-- Papéis (§17):
--
--   viewer    lê o que a organização expõe
--   reviewer  idem — a diferença dele é de fluxo, não de banco
--   editor    escreve recursos de projeto; não mexe em membros
--   admin     gere membros e projetos, lê auditoria
--   owner     tudo, e é o único que não pode desaparecer

-- ---------------------------------------------------------------------------
-- Habilitar RLS em todas as tabelas
-- ---------------------------------------------------------------------------
--
-- Habilitar sem criar policy nenhuma nega tudo. É a ordem certa: se uma policy
-- abaixo falhar, a tabela fica fechada, não aberta.

alter table public.profiles enable row level security;
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.projects enable row level security;
alter table public.audit_logs enable row level security;
alter table public.telemetry_events enable row level security;
alter table public.evaluation_runs enable row level security;
alter table public.evaluation_results enable row level security;
alter table public.healing_runs enable row level security;
alter table public.workspaces enable row level security;

-- ---------------------------------------------------------------------------
-- Profiles
-- ---------------------------------------------------------------------------

/**
 * "Compartilho alguma organização com este usuário?"
 *
 * É o que permite ver o nome de quem aparece numa lista de membros sem abrir o
 * diretório inteiro de usuários da instância.
 */
create or replace function public.shares_organization_with(other_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
	select exists (
		select 1
		from public.organization_members mine
		join public.organization_members theirs
			on theirs.organization_id = mine.organization_id
		where mine.user_id = auth.uid()
		  and theirs.user_id = other_user
	);
$$;

drop policy if exists profiles_select_self_or_co_member on public.profiles;
create policy profiles_select_self_or_co_member
	on public.profiles for select
	to authenticated
	using (id = auth.uid() or public.shares_organization_with(id));

-- O insert normal vem do trigger `on_auth_user_created`. A policy existe para o
-- caso idempotente de §25 — um upsert de reidratação — e limita-se ao próprio.
drop policy if exists profiles_insert_self on public.profiles;
create policy profiles_insert_self
	on public.profiles for insert
	to authenticated
	with check (id = auth.uid());

drop policy if exists profiles_update_self on public.profiles;
create policy profiles_update_self
	on public.profiles for update
	to authenticated
	using (id = auth.uid())
	with check (id = auth.uid());

-- Sem policy de delete: o profile morre junto com `auth.users` pelo cascade.
-- Deixar o usuário apagar o próprio profile sem apagar a conta produziria um
-- usuário autenticado sem profile — que é o estado que a migration 001 evita.

-- ---------------------------------------------------------------------------
-- Organizations
-- ---------------------------------------------------------------------------

drop policy if exists organizations_select_member on public.organizations;
create policy organizations_select_member
	on public.organizations for select
	to authenticated
	using (public.is_organization_member(id));

-- Qualquer usuário autenticado cria a sua organização; o trigger
-- `on_organization_created` o torna owner dela na mesma transação.
drop policy if exists organizations_insert_authenticated on public.organizations;
create policy organizations_insert_authenticated
	on public.organizations for insert
	to authenticated
	with check (true);

drop policy if exists organizations_update_admin on public.organizations;
create policy organizations_update_admin
	on public.organizations for update
	to authenticated
	using (public.is_organization_admin(id))
	with check (public.is_organization_admin(id));

-- Apagar a organização leva projetos, auditoria e telemetria por cascade. É a
-- operação mais destrutiva do schema, e só o owner a executa.
drop policy if exists organizations_delete_owner on public.organizations;
create policy organizations_delete_owner
	on public.organizations for delete
	to authenticated
	using (public.has_organization_role(id, array['owner']::public.organization_role[]));

-- ---------------------------------------------------------------------------
-- Organization members
-- ---------------------------------------------------------------------------

drop policy if exists organization_members_select_member on public.organization_members;
create policy organization_members_select_member
	on public.organization_members for select
	to authenticated
	using (public.is_organization_member(organization_id));

-- Gerir membros é privilégio de admin e owner (§17). `editor` não entra: a spec
-- é explícita em que ele não gerencia membros nem altera ownership.
drop policy if exists organization_members_insert_admin on public.organization_members;
create policy organization_members_insert_admin
	on public.organization_members for insert
	to authenticated
	with check (public.is_organization_admin(organization_id));

drop policy if exists organization_members_update_admin on public.organization_members;
create policy organization_members_update_admin
	on public.organization_members for update
	to authenticated
	using (public.is_organization_admin(organization_id))
	with check (public.is_organization_admin(organization_id));

drop policy if exists organization_members_delete_admin on public.organization_members;
create policy organization_members_delete_admin
	on public.organization_members for delete
	to authenticated
	using (public.is_organization_admin(organization_id));

-- ---------------------------------------------------------------------------
-- Projects
-- ---------------------------------------------------------------------------

drop policy if exists projects_select_member on public.projects;
create policy projects_select_member
	on public.projects for select
	to authenticated
	using (public.is_organization_member(organization_id));

drop policy if exists projects_insert_editor on public.projects;
create policy projects_insert_editor
	on public.projects for insert
	to authenticated
	with check (
		public.has_organization_role(
			organization_id,
			array['owner', 'admin', 'editor']::public.organization_role[]
		)
	);

drop policy if exists projects_update_editor on public.projects;
create policy projects_update_editor
	on public.projects for update
	to authenticated
	using (
		public.has_organization_role(
			organization_id,
			array['owner', 'admin', 'editor']::public.organization_role[]
		)
	)
	-- O `with check` repete a condição sobre a **linha nova**. Sem ele, um editor
	-- poderia mover um projeto para outra organização — a checagem do `using`
	-- olha só a linha antiga.
	with check (
		public.has_organization_role(
			organization_id,
			array['owner', 'admin', 'editor']::public.organization_role[]
		)
	);

drop policy if exists projects_delete_admin on public.projects;
create policy projects_delete_admin
	on public.projects for delete
	to authenticated
	using (public.is_organization_admin(organization_id));

-- ---------------------------------------------------------------------------
-- Audit logs
-- ---------------------------------------------------------------------------

-- Ler auditoria é operação administrativa (§17).
drop policy if exists audit_logs_select_admin on public.audit_logs;
create policy audit_logs_select_admin
	on public.audit_logs for select
	to authenticated
	using (public.is_organization_admin(organization_id));

-- Qualquer membro **gera** evento — auditoria registra o que as pessoas fazem, e
-- só admin escreveria um log se só admin fizesse coisas. O `user_id` é fixado no
-- próprio usuário: sem isso, um membro poderia assinar um evento com o nome de
-- outro, que é a única forma de forjar a trilha sem alterá-la.
drop policy if exists audit_logs_insert_member on public.audit_logs;
create policy audit_logs_insert_member
	on public.audit_logs for insert
	to authenticated
	with check (
		public.is_organization_member(organization_id)
		and (user_id is null or user_id = auth.uid())
	);

-- Sem policies de update e delete: append-only (§10). O trigger
-- `audit_logs_append_only` cobre a chave de serviço, que ignora RLS.
--
-- O revoke abaixo é redundante com a ausência de policy, e é defesa em
-- profundidade: uma policy `for all` criada por engano no futuro não abriria a
-- porta, porque o privilégio de tabela já não existe.
revoke update, delete on public.audit_logs from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Telemetry
-- ---------------------------------------------------------------------------

drop policy if exists telemetry_events_select_member on public.telemetry_events;
create policy telemetry_events_select_member
	on public.telemetry_events for select
	to authenticated
	using (public.can_access_project(project_id));

-- **Não há policy de insert.** A telemetria entra pelo servidor, com a chave de
-- serviço.
--
-- É uma das exceções previstas em §22 para `admin.ts`, e a alternativa é pior:
-- uma policy de insert para `anon` — necessária, já que leitor de documentação
-- não está autenticado (ADR-0011) — deixaria qualquer um com a chave pública
-- escrever linhas arbitrárias na tabela de maior cardinalidade do schema. Num
-- projeto Free Tier, isso é o botão de encher o banco.
revoke insert, update, delete on public.telemetry_events from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Evaluations
-- ---------------------------------------------------------------------------

drop policy if exists evaluation_runs_select_member on public.evaluation_runs;
create policy evaluation_runs_select_member
	on public.evaluation_runs for select
	to authenticated
	using (public.can_access_project(project_id));

drop policy if exists evaluation_runs_insert_editor on public.evaluation_runs;
create policy evaluation_runs_insert_editor
	on public.evaluation_runs for insert
	to authenticated
	with check (public.can_write_project(project_id));

drop policy if exists evaluation_runs_update_editor on public.evaluation_runs;
create policy evaluation_runs_update_editor
	on public.evaluation_runs for update
	to authenticated
	using (public.can_write_project(project_id))
	with check (public.can_write_project(project_id));

drop policy if exists evaluation_runs_delete_admin on public.evaluation_runs;
create policy evaluation_runs_delete_admin
	on public.evaluation_runs for delete
	to authenticated
	using (public.is_organization_admin(public.project_organization(project_id)));

drop policy if exists evaluation_results_select_member on public.evaluation_results;
create policy evaluation_results_select_member
	on public.evaluation_results for select
	to authenticated
	using (public.can_access_project(public.evaluation_run_project(run_id)));

drop policy if exists evaluation_results_insert_editor on public.evaluation_results;
create policy evaluation_results_insert_editor
	on public.evaluation_results for insert
	to authenticated
	with check (public.can_write_project(public.evaluation_run_project(run_id)));

-- Resultado de avaliação não se edita: ele é o que a corrida mediu. Corrigir uma
-- medição é rodar de novo, não reescrever o número.
revoke update, delete on public.evaluation_results from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Healing runs
-- ---------------------------------------------------------------------------

drop policy if exists healing_runs_select_member on public.healing_runs;
create policy healing_runs_select_member
	on public.healing_runs for select
	to authenticated
	using (public.can_access_project(project_id));

drop policy if exists healing_runs_insert_editor on public.healing_runs;
create policy healing_runs_insert_editor
	on public.healing_runs for insert
	to authenticated
	with check (public.can_write_project(project_id));

drop policy if exists healing_runs_update_editor on public.healing_runs;
create policy healing_runs_update_editor
	on public.healing_runs for update
	to authenticated
	using (public.can_write_project(project_id))
	with check (public.can_write_project(project_id));

drop policy if exists healing_runs_delete_admin on public.healing_runs;
create policy healing_runs_delete_admin
	on public.healing_runs for delete
	to authenticated
	using (public.is_organization_admin(public.project_organization(project_id)));

-- ---------------------------------------------------------------------------
-- Workspaces
-- ---------------------------------------------------------------------------

drop policy if exists workspaces_select_member on public.workspaces;
create policy workspaces_select_member
	on public.workspaces for select
	to authenticated
	using (public.can_access_project(project_id));

-- O dono é fixado em quem cria, pelo mesmo motivo do `user_id` da auditoria:
-- criar workspace no nome de outro é atribuir trabalho a quem não pediu.
drop policy if exists workspaces_insert_editor on public.workspaces;
create policy workspaces_insert_editor
	on public.workspaces for insert
	to authenticated
	with check (
		public.can_write_project(project_id)
		and (owner_user_id is null or owner_user_id = auth.uid())
	);

drop policy if exists workspaces_update_editor on public.workspaces;
create policy workspaces_update_editor
	on public.workspaces for update
	to authenticated
	using (public.can_write_project(project_id))
	with check (public.can_write_project(project_id));

-- Apagar workspace é do dono ou do admin da organização. Um editor apagar o
-- workspace de outro editor descartaria trabalho alheio sem recurso.
drop policy if exists workspaces_delete_owner_or_admin on public.workspaces;
create policy workspaces_delete_owner_or_admin
	on public.workspaces for delete
	to authenticated
	using (
		owner_user_id = auth.uid()
		or public.is_organization_admin(public.project_organization(project_id))
	);

-- ---------------------------------------------------------------------------
-- Superfície anônima
-- ---------------------------------------------------------------------------
--
-- Nenhuma policy acima concede nada a `anon` — todas são `to authenticated`. O
-- revoke torna isso explícito no catálogo em vez de deixá-lo como consequência
-- de dez policies lidas uma a uma.
--
-- A documentação continua pública e não passa por aqui: ela é estática, sai do
-- Git, e não consulta o banco (§30, ADR-0016).
revoke all on public.profiles from anon;
revoke all on public.organizations from anon;
revoke all on public.organization_members from anon;
revoke all on public.projects from anon;
revoke all on public.audit_logs from anon;
revoke all on public.telemetry_events from anon;
revoke all on public.evaluation_runs from anon;
revoke all on public.evaluation_results from anon;
revoke all on public.healing_runs from anon;
revoke all on public.workspaces from anon;
