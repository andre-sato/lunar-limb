# ADR-0022 — Supabase para estado operacional e identidade

**Status:** Proposta · **Data:** 2026-08 · **Nível C4:** Contêiner

## Contexto

A [ADR-0007](0007-estado-operacional-fora-do-git.md) colocou o estado
operacional em `data/`, ignorado pelo Git, e nomeou o preço disso na própria
seção de consequências:

> `data/` não é replicado. Rodar duas réplicas do portal exige armazenamento
> compartilhado (…) Não há backup automático. Perder o volume perde usuários e
> auditoria.

Ela também nomeou a saída, e a descartou por ser cedo demais:

> **Banco de dados para o estado operacional.** Resolveria replicação e backup, e
> acrescentaria um serviço externo ao caminho crítico do login (…) Continua sendo
> a evolução natural se o portal precisar de várias réplicas.

Três coisas mudaram desde então. O portal passou a ter mais de um repositório sob
gestão (`organization.yml`), o que torna multi-tenancy um requisito e não uma
hipótese. A trava por arquivo de `src/lib/auth/store.ts` é **em processo** —
basta uma segunda réplica para ela deixar de valer, em silêncio. E o `audit.json`
tem um limite de 5000 eventos que descarta os mais antigos: uma trilha que
esquece não é trilha.

O que **não** mudou é a decisão da [ADR-0002](0002-git-como-fonte-de-verdade.md).
Qualquer banco introduzido aqui tem que conviver com ela sem erodi-la.

## Decisão

**O Lunar Limb usa Supabase Free como infraestrutura de identidade e estado
operacional.** PostgreSQL como banco relacional, Supabase Auth como camada de
identidade, e Row Level Security como mecanismo de isolamento multi-tenant.

**O Git continua sendo a única fonte de verdade da documentação.** O banco não é
cache do conteúdo do Git, e nada de Markdown, MDX, OpenAPI ou glossário é
migrado. A fronteira da ADR-0007 permanece; o que muda é o **outro lado** dela:
onde antes havia arquivos JSON num volume, agora há um PostgreSQL.

```mermaid
flowchart TB
    subgraph git["Git — conteúdo versionado"]
        direction TB
        conteudo["src/content/<br/><i>Markdown, MDX, glossário</i>"]
        config["*.yml · evals/ · generated/<br/><i>configuração e derivados</i>"]
        schema["supabase/migrations/<br/><i>o schema, não os dados</i>"]
    end

    subgraph sb["Supabase — estado operacional"]
        direction TB
        auth["Auth<br/><i>identidade, senha, sessão</i>"]
        pg["PostgreSQL + RLS<br/><i>organizações, projetos, auditoria,<br/>telemetria, corridas, workspaces</i>"]
        st["Storage<br/><i>avatares, anexos, artefatos</i>"]
    end

    schema -->|db reset reconstrói| pg
    conteudo --> portal["Lunar Limb"]
    pg --> portal
    auth --> portal

    classDef v fill:#438dd5,stroke:#2e6295,color:#fff
    classDef e fill:#f0ad4e,stroke:#a8791f,color:#000
    class conteudo,config,schema v
    class auth,pg,st e
```

Três escolhas dentro da decisão merecem registro, porque são as que alguém
desfaria por engano.

**A RLS é obrigatória, e não uma segunda linha de defesa.** Com a chave pública
no navegador, o cliente fala PostgREST diretamente: uma checagem que só existe na
aplicação é uma checagem que se contorna não usando a aplicação. As policies são
o isolamento; o código da aplicação não repete nenhuma delas.

**O append-only da auditoria fica em trigger, não em policy.** A chave de serviço
ignora RLS, e é ela que a aplicação usa para escrever. Só o trigger vale contra
quem tem essa chave.

**O Free Tier é tratado como restrição de arquitetura.** Ele decidiu o tipo das
chaves nas tabelas de evento, os tetos de `pg_column_size` em todo `jsonb`, a
retenção da telemetria, e a ausência de qualquer dependência de `pg_cron`.

## Consequências

**O que melhorou.** Replicação e backup deixam de ser problema do operador:
várias réplicas do portal passam a compartilhar um estado consistente, com trava
no banco e não em processo. A auditoria para de esquecer. Multi-tenancy existe
desde o schema, e não como uma migração futura que reescreveria toda policy.

**O que custou.** Um serviço externo entrou no caminho do login — exatamente o
que a ADR-0007 apontou como o preço, e que a
[ADR-0016](0016-degradacao-em-vez-de-dependencia.md) obriga a pagar de forma
contida: sem Supabase, a documentação continua servida e só o que depende de
banco falha.

Há agora duas camadas de identidade no repositório: a de `src/lib/auth/`, em
arquivos, e a do Supabase Auth. Elas convivem, e conviver é o custo — uma
migração de uma para outra não foi feita nesta fase, e enquanto não for, quem
lê o código precisa saber qual está ativa.

O desenvolvimento local passou a exigir **Docker**. Um clone que só queira
renderizar a documentação continua sem precisar de nada, mas quem for mexer no
schema precisa subir o Supabase local.

Os tipos do banco viraram mais uma camada derivada versionada, com o risco
conhecido de envelhecer em silêncio. O portão de CI que regenera e compara é o
que a ADR-0005 já exige para o SDK.

**O que passou a ser possível.** O isolamento entre clientes deixou de depender
de todo `where` escrito corretamente em toda rota — passou a depender de dez
policies, testáveis diretamente em pgTAP, que valem também para SQL escrito à
mão e para o painel do Supabase.

## Alternativas consideradas

**Continuar em `data/`, com armazenamento compartilhado.** Um volume de rede
resolveria a replicação e não resolveria a trava: `withFileLock` coordena dentro
de um processo, e dois processos sobre o mesmo NFS voltam a perder escritas.
Também não daria auditoria consultável nem isolamento por tenant.

**PostgreSQL administrado por conta própria.** Mais controle, e a identidade
inteira — cadastro, recuperação de senha, rotação de token — passaria a ser
código nosso. Escrever autenticação é a forma mais cara de economizar um serviço.

**Firebase ou outro banco de documentos.** O modelo é relacional: organização,
membro, projeto, corrida, resultado. Modelá-lo em documentos trocaria as
foreign keys por consistência mantida na aplicação, e a RLS por regras de
segurança em outra linguagem.

**Migrar também o conteúdo para o banco.** Resolveria "uma fonte só" e desfaria a
ADR-0002 — pull request, revisão, histórico e `git blame` são o processo de
documentação deste projeto, não um detalhe de armazenamento. É o não-objetivo
listado em primeiro lugar na spec.

**Supabase Pro desde já.** Removeria as restrições que mais moldaram o schema.
Elas se mostraram saudáveis: retenção, teto de payload e disciplina de índice são
boas práticas que o Free apenas tornou obrigatórias. A evolução para o Pro não
exige mudança de domínio.

## Evidência

O limite de `MAX_EVENTS = 5000` em `src/lib/auth/audit.ts` descarta os eventos
mais antigos ao ser atingido. Num portal ativo, isso significa que a pergunta que
a auditoria existe para responder — *quem mudou isso, e quando?* — deixa de ter
resposta justamente para as mudanças mais antigas, que são as mais difíceis de
reconstruir de outra forma.
