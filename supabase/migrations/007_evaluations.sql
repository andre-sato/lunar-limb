-- 007 — AI evaluation runs e results
--
-- O histórico das avaliações (§12, §13). O conteúdo dos conjuntos de avaliação
-- continua versionado em `evals/` no Git — aqui fica só o que aconteceu quando
-- eles rodaram.

do $$
begin
	if not exists (select 1 from pg_type where typname = 'run_status') then
		-- Enum compartilhado por avaliações e self-healing: os dois têm o mesmo
		-- ciclo de vida, e duplicar o tipo faria as duas listas divergirem.
		create type public.run_status as enum ('pending', 'running', 'completed', 'failed', 'cancelled');
	end if;
end
$$;

create table if not exists public.evaluation_runs (
	id uuid primary key default gen_random_uuid(),
	project_id uuid not null references public.projects (id) on delete cascade,
	model text not null,
	dataset text not null,
	status public.run_status not null default 'pending',
	-- Nulo enquanto a corrida não terminou. `null` é "não medido", nunca zero
	-- (ADR-0008): zero é uma nota péssima, e ausência de nota não é nota.
	score numeric(5, 4),
	started_at timestamptz not null default now(),
	completed_at timestamptz,
	metadata jsonb not null default '{}'::jsonb,

	constraint evaluation_runs_score_range check (score is null or (score >= 0 and score <= 1)),
	constraint evaluation_runs_metadata_size check (octet_length(metadata::text) <= 8192),
	-- Uma corrida terminada sem horário de término é um registro que não permite
	-- calcular duração nenhuma; e um `completed_at` antes do início é dado sujo.
	constraint evaluation_runs_completion check (
		(status in ('completed', 'failed', 'cancelled')) = (completed_at is not null)
	),
	constraint evaluation_runs_ordering check (completed_at is null or completed_at >= started_at)
);

create index if not exists evaluation_runs_project_created_idx
	on public.evaluation_runs (project_id, started_at desc);

create table if not exists public.evaluation_results (
	id bigserial primary key,
	run_id uuid not null references public.evaluation_runs (id) on delete cascade,
	test_id text not null,
	score numeric(5, 4),
	passed boolean not null,
	latency_ms integer,
	tokens integer,
	metadata jsonb not null default '{}'::jsonb,
	created_at timestamptz not null default now(),

	constraint evaluation_results_score_range check (score is null or (score >= 0 and score <= 1)),
	constraint evaluation_results_latency check (latency_ms is null or latency_ms >= 0),
	constraint evaluation_results_tokens check (tokens is null or tokens >= 0),
	constraint evaluation_results_test_id_length check (char_length(test_id) between 1 and 200),
	constraint evaluation_results_metadata_size check (octet_length(metadata::text) <= 2048)
);

-- Os resultados são sempre lidos por corrida e paginados (§31). Não há índice
-- por projeto: chega-se aqui a partir de `evaluation_runs`.
create index if not exists evaluation_results_run_idx
	on public.evaluation_results (run_id, id);

/**
 * A organização de uma corrida de avaliação, via projeto.
 *
 * `evaluation_results` não guarda `project_id`, e denormalizá-lo só para a RLS
 * criaria uma segunda verdade sobre a quem o resultado pertence — que poderia
 * discordar da primeira.
 */
create or replace function public.evaluation_run_project(run uuid)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
	select r.project_id from public.evaluation_runs r where r.id = run;
$$;
