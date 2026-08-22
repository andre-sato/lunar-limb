# Banco de dados

Persistência em nuvem do **estado operacional** e da identidade, sobre Supabase.

A regra que organiza tudo:

> **Git é a fonte de verdade do conteúdo; o banco guarda o estado.**
> A pergunta que decide onde um dado vive: *isto deveria aparecer num pull
> request?* Se sim, Git. Se não, Supabase.

Markdown, MDX, OpenAPI, glossário, ADRs e os `*.yml` de configuração continuam
versionados e **não** foram para o banco. Ver
[ADR-0002](adr/0002-git-como-fonte-de-verdade.md) e
[ADR-0022](adr/0022-supabase-para-estado-operacional.md).

---

## 1. O que vive onde

| Dado | Onde | Por quê |
| --- | --- | --- |
| Guias, referência, changelog | Git | É conteúdo; entra por pull request |
| `governance.yml`, `health.yml`, … | Git | Acordo de equipe, revisável |
| Conjuntos de avaliação (`evals/`) | Git | Comparar corridas exige o mesmo conjunto |
| Usuários, sessões | Supabase Auth | Credencial não vai para repositório |
| Organizações, membros, projetos | PostgreSQL | Muda por uso, não por revisão |
| Auditoria | PostgreSQL | Append-only, consultável |
| Telemetria | PostgreSQL | Alto volume, com retenção |
| Avaliações, self-healing, workspaces | PostgreSQL | Histórico de execução |
| Avatares, anexos, artefatos | Supabase Storage | Binário não vai em PostgreSQL |

O `data/` local descrito na
[ADR-0007](adr/0007-estado-operacional-fora-do-git.md) continua funcionando. As
duas camadas convivem: o portal serve a documentação sem banco nenhum.

---

## 2. Modelo de dados

```text
auth.users
    │
    ▼
profiles ─────────┐
    │             │
    ▼             │
organization_members
    │
    ▼
organizations ──► audit_logs
    │
    ▼
projects
    ├── telemetry_events
    ├── evaluation_runs ──► evaluation_results
    ├── healing_runs
    └── workspaces
```

Dez tabelas, em `supabase/migrations/001` a `009`. A `010` é só RLS.

**O projeto é o tenant efetivo.** Telemetria, avaliações, self-healing e
workspaces penduram no projeto, não na organização — e chegam à organização pelo
projeto, através de `project_organization()`.

---

## 3. Isolamento: a RLS é quem decide

A cadeia é sempre a mesma:

```text
auth.uid() → organization_members → organizations → projects → recursos
```

Está implementada em quatro funções `security definer`, na migration 003 e 004:

| Função | Pergunta |
| --- | --- |
| `is_organization_member(org)` | Sou membro desta organização? |
| `is_organization_admin(org)` | Sou owner ou admin dela? |
| `can_access_project(proj)` | Este projeto é de uma organização minha? |
| `can_write_project(proj)` | E posso escrever nele? |

**Elas são `security definer` por necessidade, não por conveniência.** Uma policy
sobre `organization_members` que consultasse `organization_members` recursaria
para sempre; a função roda com os privilégios do dono, ignora RLS e corta o
ciclo. O `set search_path = public` que acompanha cada uma fecha o vetor clássico
de uma função `security definer`: um schema plantado pelo chamador.

### Papéis

| Papel | Lê | Escreve recursos | Gere membros | Lê auditoria |
| --- | --- | --- | --- | --- |
| `viewer` | ✅ | — | — | — |
| `reviewer` | ✅ | — | — | — |
| `editor` | ✅ | ✅ | — | — |
| `admin` | ✅ | ✅ | ✅ | ✅ |
| `owner` | ✅ | ✅ | ✅ | ✅ |

`reviewer` e `viewer` são idênticos no banco: a diferença entre eles é de fluxo
de trabalho, e não havia por que inventar uma diferença de permissão para
justificar dois nomes.

Duas invariantes ficam em trigger, e não na aplicação, porque precisam valer
também para quem escreve SQL à mão:

- **quem cria a organização vira `owner`** (`on_organization_created`) — sem
  isso, o criador ficaria trancado do lado de fora do que acabou de criar;
- **a organização nunca fica sem `owner`** (`protect_last_owner`) — um owner que
  se rebaixa "só para testar" produziria um estado do qual não se sai pela
  aplicação.

---

## 4. Auditoria é append-only, e o banco garante

`audit_logs` não aceita `UPDATE` nem `DELETE`:

- as policies de RLS não concedem nenhum dos dois;
- `revoke update, delete` tira o privilégio de tabela;
- o trigger `audit_logs_append_only` recusa a operação **mesmo com a chave de
  serviço** — que é justamente o que a aplicação usa e o que ignora RLS.

Sem o trigger, o append-only seria uma promessa da aplicação sobre si mesma, que
é o tipo de garantia que a auditoria existe para não precisar dar.

A única saída de linhas é deliberadamente estreita: uma transação que declare
`set_config('app.audit_prune', 'on', true)`. Não há atalho, porque a única forma
de podar a trilha deve ser escrever que se está podando a trilha.

---

## 5. Telemetria sem identidade

`telemetry_events` não tem `user_id`, e isso é decisão registrada em
[ADR-0011](adr/0011-telemetria-sem-identidade.md). `anonymous_id` é pseudônimo,
opcional, e não deve ser derivado de e-mail, IP ou qualquer coisa que
reidentifique alguém.

**A escrita não passa pelo cliente.** A migration 010 revoga `insert` de `anon` e
de `authenticated`; a ingestão é do servidor, com a chave de serviço. A
alternativa seria conceder insert a `anon` — necessário, já que o leitor de
documentação não está autenticado —, e isso daria a qualquer um com a chave
pública o direito de escrever linhas arbitrárias na tabela de maior cardinalidade
do schema. Num projeto Free Tier, é o botão de encher o banco.

Retenção: **30 dias**, aplicada por `prune_telemetry_events()`. Ela é uma função
e não um job agendado porque `pg_cron` não existe no Free Tier — o gatilho é
externo:

```bash
npm run db:prune
```

---

## 6. Camadas de acesso

```text
src/lib/supabase/
├── env.ts             leitura das variáveis; a guarda da chave de serviço
├── client.ts          navegador — chave pública, sujeito à RLS
├── server.ts          servidor com a sessão do usuário — sujeito à RLS
├── admin.ts           chave de serviço — IGNORA a RLS
├── types.ts           a superfície que a aplicação importa
└── database.types.ts  gerado por `npm run db:types`
```

**A escolha entre `server.ts` e `admin.ts` é a decisão de segurança mais
frequente deste código.** A pergunta que a resolve: *existe um usuário logado
nesta operação?* Se existe, é ele quem deve consultar o banco — a resposta sai
filtrada pela RLS, e a rota não precisa lembrar de filtrar nada.

`admin.ts` tem três usos legítimos, todos sem usuário no caminho: ingestão de
telemetria, retenção, e scripts de manutenção. O risco de qualquer outro uso é
específico: um `where` esquecido numa rota de chave de serviço não devolve zero
linhas — devolve as de todas as organizações.

### Repositórios

`src/lib/repositories/` tem um arquivo por agregado, mais `shared.ts` com
paginação e tradução de erro. Nenhuma chamada ao Supabase deve aparecer fora
dessa pasta.

Os métodos de listagem **não recebem `userId`**. O usuário é o da sessão, e
aceitar o parâmetro sugeriria que informar outro traria os dados dele — não
traria, porque a RLS o ignoraria, e uma assinatura que promete o que não entrega
é pior do que uma restrita.

Paginação: página de **50** por padrão, teto de **200**. O teto existe porque o
tamanho vem da URL, e `?pageSize=100000` é um `SELECT *` sem filtro escrito de
outro jeito.

---

## 7. Ambiente local

Exige Docker.

```bash
npm run db:start
```

Sobe PostgreSQL, Auth, Storage e Studio, e imprime a URL e as chaves para o
`.env`. O desenvolvedor não precisa do projeto remoto para nada.

| Comando | O que faz |
| --- | --- |
| `npm run db:start` | Sobe o Supabase local |
| `npm run db:stop` | Derruba |
| `npm run db:reset` | Recria o banco do zero a partir das migrations |
| `npm run db:migrate` | Aplica as migrations pendentes |
| `npm run db:types` | Regenera `database.types.ts` |
| `npm run db:test` | Roda os testes de RLS (pgTAP) |
| `npm run db:prune` | Aplica a retenção da telemetria |

`db:reset` é o que prova o que as migrations prometem: o schema inteiro
reconstruído a partir do Git.

### Variáveis

```env
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
```

`SUPABASE_SERVICE_ROLE_KEY` **nunca** vai para o navegador, nunca é commitada,
nunca aparece em log. Note que ela não tem o prefixo `PUBLIC_`, e isso não é
estilo: `PUBLIC_` é exatamente o que faria o Astro embutir o valor no bundle do
cliente. `src/lib/supabase/env.ts` lança se alguém tentar lê-la no navegador.

---

## 8. Testes

Em dois lugares, por razões diferentes:

| Onde | O quê | Precisa de Docker |
| --- | --- | --- |
| `tests/supabase-schema.test.ts` | RLS habilitada, índices de §28, tetos de payload, ausência de seed | Não |
| `tests/supabase-repositories.test.ts` | Paginação, tradução de erro, degradação | Não |
| `supabase/tests/rls.test.sql` | As policies, com usuários de verdade | Sim |

Os dois primeiros rodam em `npm test`, em qualquer clone. Um
`enable row level security` esquecido numa tabela nova aparece em um segundo, e
não só no CI — RLS esquecida é a falha mais cara que este schema pode ter.

O terceiro é o único que testa policy de verdade. Um teste que passasse pela
aplicação estaria medindo o filtro da aplicação, e é justamente o filtro da
aplicação que a RLS existe para tornar dispensável. Ele monta o cenário
obrigatório:

```text
User A → Organization A → Project A
User B → Organization B → Project B

User A NÃO acessa Project B
User B NÃO acessa Project A
```

---

## 9. Free Tier como restrição de arquitetura

Não é limite de custo — é o que decidiu várias escolhas do schema:

- `bigserial` em `telemetry_events` e `evaluation_results`, não `uuid`: numa
  tabela de eventos a chave é o grosso do índice, um bigint ocupa metade de um
  uuid, e ele insere em ordem — sem a fragmentação de índice que um uuid v4
  aleatório provoca;
- teto de `pg_column_size` em todo `jsonb`, porque é o produto volume × tamanho
  que consome a cota;
- retenção na telemetria;
- índices **só** para os caminhos de §28;
- `changes` do self-healing guarda metadado, nunca o diff;
- nada de `pg_cron`, `pg_net` ou extensão de plano pago.

---

## 10. Degradação

O Supabase fora do ar **não** derruba a documentação:

```text
Renderização da documentação  →  continua
Login, auditoria, telemetria,
histórico, workspaces         →  falham
```

`getSupabaseEnv()` devolve `null` sem configuração, e os clientes devolvem `null`
em vez de lançar. `audit.record()` e `telemetry.record()` nunca lançam — perder
um registro é ruim, derrubar a operação que o originou é pior. Ver
[ADR-0016](adr/0016-degradacao-em-vez-de-dependencia.md).

---

## 11. Backup

Não há simetria entre as duas camadas, e é importante não supor que haja:

```text
Git       → versiona e recupera o conteúdo
Supabase  → guarda o estado operacional, sem histórico equivalente
```

As migrations no Git reconstroem o **schema**. Os **dados** não estão no Git e
não têm o mesmo versionamento — perder o projeto Supabase perde usuários,
auditoria e telemetria; o conteúdo sobrevive porque está versionado.

---

## 12. Limites conhecidos

- **A numeração das migrations é a da spec** (`001`…`010`), não o timestamp que
  `supabase migration new` gera. Migrations novas devem continuar a sequência.
- **`database.types.ts` desta primeira versão foi escrito à mão** a partir das
  migrations, num ambiente sem Docker. Rode `npm run db:types` na primeira
  oportunidade: a saída canônica do gerador substitui o arquivo, e o portão de CI
  passa a compará-las a cada pull request.
- **Não há convite por e-mail.** `members.add()` recebe o id de um usuário que já
  existe no Auth. Convite exige envio de mensagem e token de aceite, fora do
  escopo desta fase.
- **Social login, SSO e MFA ficam fora** desta implementação.
