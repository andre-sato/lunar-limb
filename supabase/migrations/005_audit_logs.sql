-- 005 — Audit logs
--
-- Substitui o `data/audit.json` da ADR-0007. A diferença que importa não é o
-- armazenamento: é que o arquivo era regravado inteiro a cada evento e podia,
-- em princípio, ser reescrito. Aqui o append-only é imposto pelo banco (§10).

create table if not exists public.audit_logs (
	id uuid primary key default gen_random_uuid(),
	organization_id uuid not null references public.organizations (id) on delete cascade,
	-- `on delete set null` e não `cascade`: apagar o usuário não pode apagar a
	-- trilha do que ele fez. Um log que some junto com o ator não serve para
	-- investigar nada.
	user_id uuid references public.profiles (id) on delete set null,
	action text not null,
	resource_type text not null,
	resource_id text,
	metadata jsonb not null default '{}'::jsonb,
	created_at timestamptz not null default now(),

	constraint audit_logs_action_length check (char_length(action) between 1 and 120),
	constraint audit_logs_resource_type_length check (char_length(resource_type) between 1 and 60),
	-- Teto de payload (§4). Sem ele, um `metadata` grande transforma a trilha de
	-- auditoria no maior consumo de disco do projeto e estoura o Free Tier.
	--
	-- `octet_length(...::text)` e não `pg_column_size(...)`: o segundo mediria o
	-- tamanho já comprimido, que é o número certo para disco e o errado para um
	-- limite de API — e, sendo `stable`, o Postgres o recusa num check, que exige
	-- função `immutable`.
	constraint audit_logs_metadata_size check (octet_length(metadata::text) <= 8192)
);

-- §28. A leitura de auditoria é sempre "esta organização, mais recentes
-- primeiro" — o índice descendente serve a consulta na ordem em que ela é feita.
create index if not exists audit_logs_organization_created_idx
	on public.audit_logs (organization_id, created_at desc);

/**
 * Append-only imposto pelo banco (§10, §32).
 *
 * As policies de RLS já não concedem `update` nem `delete`, mas RLS não vale
 * para `service_role` — e é exatamente a chave de serviço que a aplicação usa
 * para escrever auditoria. Sem este trigger, o append-only seria uma promessa da
 * aplicação sobre si mesma, que é o tipo de garantia que a auditoria existe para
 * não precisar dar.
 *
 * `DELETE` tem uma exceção nomeada: a retenção (§27). Ela precisa declarar-se
 * com `set_config('app.audit_prune', 'on', true)`, e o `true` limita o efeito à
 * transação corrente — não há como deixar a porta aberta por engano.
 */
create or replace function public.forbid_audit_mutation()
returns trigger
language plpgsql
as $$
begin
	if tg_op = 'DELETE' then
		if coalesce(current_setting('app.audit_prune', true), 'off') = 'on' then
			return old;
		end if;
		raise exception 'audit_logs é append-only: DELETE não é permitido'
			using errcode = 'insufficient_privilege';
	end if;

	raise exception 'audit_logs é append-only: UPDATE não é permitido'
		using errcode = 'insufficient_privilege';
end;
$$;

drop trigger if exists audit_logs_append_only on public.audit_logs;
create trigger audit_logs_append_only
	before update or delete on public.audit_logs
	for each row execute function public.forbid_audit_mutation();
