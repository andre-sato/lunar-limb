-- 006 — Telemetry events
--
-- A tabela de maior cardinalidade do schema, e a que decide se o projeto cabe no
-- Free Tier (§4, §27). Duas escolhas seguem daí: sem identidade (ADR-0011,
-- §11) e com retenção aplicada na escrita.

create table if not exists public.telemetry_events (
	id bigserial primary key,
	project_id uuid not null references public.projects (id) on delete cascade,
	event_type text not null,
	-- Identificador pseudônimo, opcional, sem vínculo com `auth.users`. A coluna
	-- não é `user_id` de propósito: telemetria sem identidade (ADR-0011) é uma
	-- decisão do projeto, e uma FK para o usuário a desfaria em uma migration.
	anonymous_id text,
	metadata jsonb not null default '{}'::jsonb,
	created_at timestamptz not null default now(),

	constraint telemetry_events_event_type_length check (char_length(event_type) between 1 and 80),
	constraint telemetry_events_anonymous_id_length check (
		anonymous_id is null or char_length(anonymous_id) <= 64
	),
	-- Payload menor que o da auditoria: telemetria tem ordens de grandeza mais
	-- linhas, e é o produto volume × tamanho que consome a cota.
	constraint telemetry_events_metadata_size check (octet_length(metadata::text) <= 2048)
);

-- `bigserial` em vez de `uuid`: numa tabela de eventos, a chave é o grosso do
-- índice, e um bigint ocupa metade de um uuid. Também insere em ordem, o que
-- evita a fragmentação de índice que um uuid v4 aleatório provoca.

-- §28, §31: todo acesso é por projeto e janela de tempo. Não há índice por
-- `event_type` — filtrar tipo dentro de uma janela já curta não paga o custo de
-- manter mais um índice em escrita (§4).
create index if not exists telemetry_events_project_created_idx
	on public.telemetry_events (project_id, created_at desc);

/**
 * Retenção (§27).
 *
 * Padrão de 30 dias, como a spec propõe. Escrita como função e não como job
 * agendado porque pg_cron não está disponível no Free Tier — deixá-la aqui
 * permite chamá-la do CI, de um cron externo ou à mão, sem que o schema dependa
 * de um recurso pago (§4).
 *
 * Devolve quantas linhas saíram, para que quem a chama possa registrar isso.
 */
create or replace function public.prune_telemetry_events(retention_days integer default 30)
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
	removed bigint;
begin
	if retention_days < 1 then
		raise exception 'retention_days precisa ser >= 1';
	end if;

	delete from public.telemetry_events
	where created_at < now() - make_interval(days => retention_days);

	get diagnostics removed = row_count;
	return removed;
end;
$$;
