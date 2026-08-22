-- 008 — Self-healing runs
--
-- O histórico das execuções de self-healing (§14). O que a execução *escreveu*
-- continua no Git: `changes` guarda metadado da execução — quais arquivos,
-- quantas linhas, qual pull request —, nunca o texto produzido.
--
-- Guardar o diff aqui criaria uma segunda fonte de verdade do conteúdo, que é
-- precisamente o não-objetivo declarado em §38.

create table if not exists public.healing_runs (
	id uuid primary key default gen_random_uuid(),
	project_id uuid not null references public.projects (id) on delete cascade,
	-- O que disparou: `schedule`, `manual`, `ci`, `gap`. Texto e não enum — a
	-- lista de gatilhos muda com mais frequência do que vale uma migration.
	trigger text not null,
	status public.run_status not null default 'pending',
	started_at timestamptz not null default now(),
	completed_at timestamptz,
	changes jsonb not null default '[]'::jsonb,
	metadata jsonb not null default '{}'::jsonb,

	constraint healing_runs_trigger_length check (char_length(trigger) between 1 and 60),
	-- `changes` precisa ser uma lista: um objeto solto aqui obrigaria todo leitor
	-- a tratar as duas formas.
	constraint healing_runs_changes_is_array check (jsonb_typeof(changes) = 'array'),
	-- O teto é o que impede `changes` de virar depósito de diff (§4, §14).
	constraint healing_runs_changes_size check (octet_length(changes::text) <= 16384),
	constraint healing_runs_metadata_size check (octet_length(metadata::text) <= 4096),
	constraint healing_runs_completion check (
		(status in ('completed', 'failed', 'cancelled')) = (completed_at is not null)
	),
	constraint healing_runs_ordering check (completed_at is null or completed_at >= started_at)
);

create index if not exists healing_runs_project_created_idx
	on public.healing_runs (project_id, started_at desc);
