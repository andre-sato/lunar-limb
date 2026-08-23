# ADR-0023 — Aninhamento de páginas na navegação, em dados

**Status:** Proposta · **Data:** 2026-08 · **Nível C4:** Componente

## Contexto

A tela *Organizar a navegação* do editor
([`SidebarOrganizerModal.tsx`](../../src/components/editor/SidebarOrganizerModal.tsx))
hoje reordena uma lista **plana** de páginas dentro de grupos. A spec *Page
Nesting via Drag & Drop* pede uma segunda operação: arrastar uma página **para
dentro** de outra, formando uma árvore de até cinco níveis.

O pedido faz sentido — `guides/` tem 45 páginas em sete grupos, e três grupos já
passam do limite de oito itens que a própria validação avisa
(`SB-LARGE-GROUP`). Mas a spec parte de quatro premissas que o repositório não
sustenta. Registrá-las é o ponto desta ADR: o que foi implementado difere do que
foi pedido, e a diferença não é omissão.

### Premissa 1 — «persistir no Supabase, tabela `pages`»

Não existe tabela `pages`. As dez migrations em `supabase/migrations/` cobrem
perfis, organizações, projetos, auditoria, telemetria, avaliações, cura e
workspaces — **estado operacional**, exatamente o recorte que a
[ADR-0022](0022-supabase-para-estado-operacional.md) definiu. O conteúdo e a sua
organização são Git, pela [ADR-0002](0002-git-como-fonte-de-verdade.md).

Há um impedimento mecânico além do princípio: `astro.config.mjs` monta a barra
lateral com um `import` estático de `src/config/sidebar.json`. A configuração da
Astro é avaliada de forma síncrona, antes de qualquer runtime; não há onde
esperar por uma consulta ao banco. Persistir a hierarquia no Supabase exigiria
um passo de exportação para JSON antes de todo build — ou seja, o JSON
continuaria sendo a fonte de verdade do build, e o banco viraria a cópia. Isso é
precisamente o «segundo modelo paralelo de navegação» que a §28 da própria spec
proíbe.

**Decisão:** a hierarquia vive em `src/config/sidebar.json`, versionada. Sem
migration, sem tabela, sem `parent_id`.

### Premissa 2 — «`parentId` e `position` em registros planos»

A spec modela a árvore como lista adjacente (`id`, `parent_id`, `position`) — a
forma certa para um banco relacional, e a errada para um arquivo JSON
versionado. Em lista adjacente, mover uma subárvore reescreve linhas espalhadas
pelo arquivo e produz um diff que não se lê. Aninhado, mover uma subárvore move
um bloco contíguo, e o diff mostra a operação.

A lista adjacente também precisa de validação contra ciclos e órfãos (spec §24).
Numa estrutura aninhada esses dois estados são **inexprimíveis**: um nó aparece
uma vez, dentro de um pai. `JSON.parse` não produz ciclo.

**Decisão:** árvore aninhada. `SELF_NESTING` e `DESCENDANT_NESTING` continuam
existindo como checagens da *operação de mover* — que é onde o ciclo poderia
nascer — e não como checagens do dado em repouso.

### Premissa 3 — «a Starlight renderiza uma página com filhas»

Renderiza, mas não do jeito assumido. O esquema da Starlight
(`schemas/sidebar.ts`) tem dois tipos de entrada: **link** (`slug` ou `link`,
sem filhos) e **grupo** (`label` + `items`, sem link). Não existe entrada que
seja link *e* tenha filhos. Uma página com filhas não tem representação direta.

A serialização escolhida: um nó com filhos vira um **grupo** rotulado com o
título da página, cujo primeiro item é a própria página. Na barra lateral, o
leitor vê o nome da seção e, logo abaixo, a página que dá nome a ela — e o link
para o pai não desaparece.

Isso tem um custo que precisa ser dito: **o menu do topo achata a árvore em dois
níveis** ([`top-nav.ts`](../../src/lib/nav/top-nav.ts)), por uma decisão
anterior — submenu dentro de submenu é ruim de operar com mouse e pior com
teclado. Uma página no nível 4 aparece no topo como um link comum sob o título
do seu pai imediato. A profundidade é real na barra lateral, achatada no topo.

### Premissa 4 — «cinco níveis»

Cinco é um número escolhido pela spec, não pelo portal. Mantido como pedido, mas
como constante nomeada (`MAX_NESTING_DEPTH`) e com uma ressalva registrada: no
arranjo atual, o nível 5 fica sob «Guias › Grupo › …», o que dá sete degraus de
indentação numa coluna estreita. A avaliação é que **três níveis é o que a
navegação deste portal comporta bem**; o limite de cinco é o teto que bloqueia,
não a recomendação. Mudar o teto é editar uma constante e um teste.

## Decisão

Aninhamento em dados, na mesma fonte de verdade que já existe.

O item de `sidebar.json` deixa de ser sempre uma string e passa a ser
`string | { slug, children }`:

```json
{
	"items": [
		"guides/getting-started",
		{ "slug": "guides/editor", "children": ["guides/diagramas"] }
	]
}
```

Uma folha continua sendo uma string. Isso não é açúcar sintático: mantém o
arquivo atual byte a byte idêntico enquanto ninguém aninhar nada, e o primeiro
diff de nesting mostra só a linha que mudou.

A lógica de árvore fica em [`page-tree.ts`](../../src/lib/editor/page-tree.ts),
pura e sem `node:fs` — pela mesma razão que já separou `sidebar-validate.ts`: o
componente do editor importa, e um `import` de `node:fs` iria para o bundle do
navegador. Cliente e servidor rodam **a mesma** validação, e o `PUT` a roda de
novo (spec §27) porque uma checagem que só existe no cliente não é garantia
nenhuma.

## Opções consideradas

### A — Aninhar em `sidebar.json` (escolhida)

| Dimensão | Avaliação |
| --- | --- |
| Complexidade | Baixa — um tipo recursivo e uma serialização |
| Fonte de verdade | Uma só, a que o build já lê |
| Diff | Legível: mover subárvore move um bloco |
| Ciclos e órfãos | Inexprimíveis por construção |
| Custo | O nó com filhos vira grupo na Starlight, não link com filhos |

### B — Tabela `pages` no Supabase (a da spec)

| Dimensão | Avaliação |
| --- | --- |
| Complexidade | Alta — migration, RLS, repositório, exportação para o build |
| Fonte de verdade | Duas: o banco e o JSON que o build precisa |
| Diff | Nenhum — a organização sai do histórico do Git |
| Ciclos e órfãos | Possíveis; exigem constraint recursiva e validação |
| Custo | Contradiz a ADR-0002 e a §28 da própria spec |

### C — Mover arquivos no disco

Aninhar `guides/oauth.mdx` em `guides/authentication/oauth.mdx` daria hierarquia
de graça, via `autogenerate`. E trocaria `/guides/oauth/` por
`/guides/authentication/oauth/` — quebrando links internos, links externos e
referências de conteúdo reutilizável. É a opção que a issue #11 já descartou, e
a §15 da spec chega à mesma conclusão por conta própria. Descartada de novo.

## Consequências

**Fica mais fácil.** Sete grupos com 45 páginas passam a poder ter subestrutura
sem inventar mais grupos de primeiro nível. Os avisos `SB-LARGE-GROUP` abertos
hoje têm agora uma saída que não é «crie outro grupo».

**Fica mais difícil.** O modelo de dados da navegação tem duas formas para o
mesmo conceito — string e objeto. `normalizeSidebar` absorve a diferença, mas
quem ler o JSON cru vê as duas.

**A validação ganha um erro novo** (`SB-MAX-DEPTH`), e a checagem de órfãs passa
a percorrer a árvore em vez de concatenar listas.

**A profundidade não aparece no menu do topo.** Quem aninhar esperando vê-la lá
vai encontrar a árvore achatada. Está dito no guia de navegação.

**A revisar:** se o uso mostrar que ninguém passa do nível 3, baixar
`MAX_NESTING_DEPTH` para 3 tira indentação inútil da coluna e simplifica o
feedback de arraste.

## Itens de implementação

1. [x] Tipo recursivo em `sidebar-validate.ts`, aceitando string e objeto
2. [x] `page-tree.ts` — profundidade, altura, descendência, `movePage`
3. [x] `SB-MAX-DEPTH` e percurso recursivo na validação
4. [x] Serialização para a Starlight em `src/lib/nav/sidebar-items.ts`
5. [x] Três zonas de soltura no editor, com motivo visível quando inválida
6. [x] Recuar e avançar nível por teclado, sem mouse
7. [x] Testes de unidade e do fluxo completo
8. [x] Guia de navegação atualizado
