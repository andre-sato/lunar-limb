-- Testes de RLS (§34).
--
-- Rodam com `npm run db:test`, que é `supabase test db` — pgTAP dentro do
-- próprio Postgres. É a única forma de testar policy de verdade: um teste que
-- passasse pela aplicação estaria medindo o filtro da aplicação, e é justamente
-- o filtro da aplicação que a RLS existe para tornar dispensável.
--
-- O cenário obrigatório da spec está montado abaixo:
--
--     User A -> Organization A -> Project A
--     User B -> Organization B -> Project B
--
--     User A NÃO PODE acessar Project B
--     User B NÃO PODE acessar Project A

begin;

create extension if not exists pgtap with schema extensions;

-- pgTAP compara o número de asserções executadas com este plano. Um teste que
-- deixasse de rodar — por um erro antes dele, por exemplo — passaria despercebido
-- sem o plano, porque "nenhuma falha" e "nenhum teste" têm a mesma aparência.
select plan(20);

-- ---------------------------------------------------------------------------
-- Ferramenta: virar um usuário autenticado
-- ---------------------------------------------------------------------------
--
-- `set local role` não aceita variável, e as claims do JWT precisam ser
-- montadas a partir do id. Daí a função — e o `set local`, que faz tudo voltar
-- ao normal no fim da transação.

create or replace function pg_temp.authenticate_as(user_id uuid)
returns void
language plpgsql
as $$
begin
	perform set_config(
		'request.jwt.claims',
		json_build_object('sub', user_id::text, 'role', 'authenticated')::text,
		true
	);
	execute 'set local role authenticated';
end;
$$;

create or replace function pg_temp.as_superuser()
returns void
language plpgsql
as $$
begin
	execute 'reset role';
	perform set_config('request.jwt.claims', null, true);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cenário
-- ---------------------------------------------------------------------------

-- Ids fixos: um teste que falha com uuid aleatório é um teste cuja saída não se
-- pode comparar entre execuções.
\set user_a '''aaaaaaaa-0000-4000-8000-000000000001'''
\set user_b '''bbbbbbbb-0000-4000-8000-000000000002'''
\set user_viewer '''cccccccc-0000-4000-8000-000000000003'''
\set user_editor '''dddddddd-0000-4000-8000-000000000004'''
\set user_admin '''eeeeeeee-0000-4000-8000-000000000005'''

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
	(:user_a::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'a@example.test', '', now(), now()),
	(:user_b::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b@example.test', '', now(), now()),
	(:user_viewer::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'viewer@example.test', '', now(), now()),
	(:user_editor::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'editor@example.test', '', now(), now()),
	(:user_admin::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'admin@example.test', '', now(), now());

-- O trigger `on_auth_user_created` já criou os profiles. Verificar isso aqui é
-- verificar §25 no caminho real, não num insert montado pelo teste.
select is(
	(select count(*) from public.profiles where id in (:user_a::uuid, :user_b::uuid)),
	2::bigint,
	'o trigger cria profile para cada usuário do Auth'
);

insert into public.organizations (id, name, slug) values
	('11111111-0000-4000-8000-000000000001', 'Org A', 'org-a'),
	('22222222-0000-4000-8000-000000000002', 'Org B', 'org-b');

insert into public.organization_members (organization_id, user_id, role) values
	('11111111-0000-4000-8000-000000000001', :user_a::uuid, 'owner'),
	('11111111-0000-4000-8000-000000000001', :user_viewer::uuid, 'viewer'),
	('11111111-0000-4000-8000-000000000001', :user_editor::uuid, 'editor'),
	('11111111-0000-4000-8000-000000000001', :user_admin::uuid, 'admin'),
	('22222222-0000-4000-8000-000000000002', :user_b::uuid, 'owner');

insert into public.projects (id, organization_id, name, slug) values
	('aaaa1111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001', 'Project A', 'project-a'),
	('bbbb2222-0000-4000-8000-000000000002', '22222222-0000-4000-8000-000000000002', 'Project B', 'project-b');

insert into public.audit_logs (organization_id, user_id, action, resource_type, resource_id) values
	('11111111-0000-4000-8000-000000000001', :user_a::uuid, 'project.created', 'project', 'aaaa1111-0000-4000-8000-000000000001');

insert into public.telemetry_events (project_id, event_type) values
	('aaaa1111-0000-4000-8000-000000000001', 'documentation.viewed'),
	('bbbb2222-0000-4000-8000-000000000002', 'documentation.viewed');

-- ---------------------------------------------------------------------------
-- Isolamento entre tenants — o teste obrigatório de §34
-- ---------------------------------------------------------------------------

select pg_temp.authenticate_as(:user_a::uuid);

select is(
	(select count(*) from public.organizations),
	1::bigint,
	'User A vê exatamente uma organização — a dele'
);

select is(
	(select count(*) from public.organizations where slug = 'org-b'),
	0::bigint,
	'User A não vê Organization B'
);

select is(
	(select count(*) from public.projects where slug = 'project-a'),
	1::bigint,
	'User A vê Project A'
);

select is(
	(select count(*) from public.projects where slug = 'project-b'),
	0::bigint,
	'User A NÃO acessa Project B'
);

select is(
	(select count(*) from public.telemetry_events),
	1::bigint,
	'User A só vê a telemetria do próprio projeto'
);

-- Um profile de outra organização é invisível: compartilhar nada significa não
-- aparecer nem pelo nome.
select is(
	(select count(*) from public.profiles where id = :user_b::uuid),
	0::bigint,
	'User A não vê o profile de User B'
);

select pg_temp.as_superuser();
select pg_temp.authenticate_as(:user_b::uuid);

select is(
	(select count(*) from public.projects where slug = 'project-a'),
	0::bigint,
	'User B NÃO acessa Project A'
);

select is(
	(select count(*) from public.audit_logs),
	0::bigint,
	'User B não vê a auditoria de Organization A'
);

-- ---------------------------------------------------------------------------
-- Papéis (§17, §34)
-- ---------------------------------------------------------------------------

select pg_temp.as_superuser();
select pg_temp.authenticate_as(:user_viewer::uuid);

select is(
	(select count(*) from public.projects where slug = 'project-a'),
	1::bigint,
	'viewer lê os projetos da organização'
);

-- Um UPDATE recusado pela RLS não lança: ele simplesmente não encontra linha
-- para alterar. Contar as linhas afetadas é a única forma de ver a diferença.
with attempted as (
	update public.projects set name = 'renomeado pelo viewer'
	where slug = 'project-a'
	returning 1
)
select is((select count(*) from attempted), 0::bigint, 'viewer NÃO modifica projeto');

select pg_temp.as_superuser();
select pg_temp.authenticate_as(:user_editor::uuid);

with attempted as (
	update public.projects set name = 'renomeado pelo editor'
	where slug = 'project-a'
	returning 1
)
select is((select count(*) from attempted), 1::bigint, 'editor modifica projeto');

-- Editor não gerencia membros. Aqui o INSERT **lança**, porque um `with check`
-- violado é erro, não linha ausente.
select throws_ok(
	format(
		'insert into public.organization_members (organization_id, user_id, role) values (%L, %L, %L)',
		'11111111-0000-4000-8000-000000000001',
		'bbbbbbbb-0000-4000-8000-000000000002',
		'viewer'
	),
	'42501',
	null,
	'editor NÃO adiciona membro'
);

select is(
	(select count(*) from public.audit_logs),
	0::bigint,
	'editor não lê auditoria — ela é administrativa'
);

select pg_temp.as_superuser();
select pg_temp.authenticate_as(:user_admin::uuid);

select lives_ok(
	format(
		'insert into public.organization_members (organization_id, user_id, role) values (%L, %L, %L)',
		'11111111-0000-4000-8000-000000000001',
		'bbbbbbbb-0000-4000-8000-000000000002',
		'viewer'
	),
	'admin adiciona membro'
);

select is(
	(select count(*) from public.audit_logs),
	1::bigint,
	'admin lê a auditoria da organização'
);

-- ---------------------------------------------------------------------------
-- Auditoria append-only (§10, §34)
-- ---------------------------------------------------------------------------

select throws_ok(
	$$update public.audit_logs set action = 'forjado'$$,
	null,
	null,
	'auditoria não pode ser alterada'
);

select throws_ok(
	$$delete from public.audit_logs$$,
	null,
	null,
	'auditoria não pode ser apagada'
);

-- ---------------------------------------------------------------------------
-- Telemetria: sem escrita pelo cliente (§11)
-- ---------------------------------------------------------------------------

select throws_ok(
	format(
		'insert into public.telemetry_events (project_id, event_type) values (%L, %L)',
		'aaaa1111-0000-4000-8000-000000000001',
		'documentation.viewed'
	),
	'42501',
	null,
	'cliente autenticado NÃO escreve telemetria — a ingestão é pelo servidor'
);

-- ---------------------------------------------------------------------------
-- A organização não fica sem owner
-- ---------------------------------------------------------------------------

select pg_temp.as_superuser();

select throws_ok(
	format(
		'update public.organization_members set role = %L where organization_id = %L and user_id = %L',
		'viewer',
		'11111111-0000-4000-8000-000000000001',
		'aaaaaaaa-0000-4000-8000-000000000001'
	),
	'23000',
	null,
	'o último owner não pode ser rebaixado'
);

select * from finish();

rollback;
